/**
 * Lo que el copiloto muestra en el WORKSPACE (pestañas Vuelos / Fechas) en vez de
 * volcar todo en el chat. PURO: arma los datos; el controlador los pone en pantalla.
 *
 *  - `pickDisplayResults`: qué itinerarios viajan a la pestaña Vuelos (un mes entero
 *    puede traer miles): los más baratos, los de escala más corta y los más rápidos;
 *  - `formFromDisplay`: el formulario equivalente a lo que buscó el agente, para que
 *    elegir una celda de la grilla o un día del calendario siga funcionando igual que
 *    en una búsqueda manual;
 *  - `recommendedPicks`: las 2-3 tarjetas que quedan en el chat (la primera de cada
 *    ranking que consultó el agente, sin repetir).
 */

import type { FlightFormValues } from "@/components/SearchForm";
import type { FlightResult } from "@/lib/flights/types";
import { longestLayoverMinutes } from "@/lib/flights/itinerary";
import { BASE_FORM } from "@/lib/quote/planToForm";
import { shiftDate } from "@/lib/flights/cheapest";
import type { OptionRow, Ranking } from "./presentation";
import type { ToolDisplay } from "./tools/types";

/** Itinerarios por búsqueda que viajan a la pestaña Vuelos. */
export const DISPLAY_MAX_RESULTS = 300;

const usdOf = (r: FlightResult) => r.provenance?.usd.amount ?? r.priceUsd ?? r.price;

/**
 * Los itinerarios que se muestran: hasta `max`, repartidos entre los más baratos (la
 * mitad), los de escala más corta y los más rápidos. Ordenados por precio.
 */
export function pickDisplayResults(results: FlightResult[], max = DISPLAY_MAX_RESULTS): FlightResult[] {
  if (results.length <= max) return [...results].sort((a, b) => usdOf(a) - usdOf(b));
  const keep = new Map<string, FlightResult>();
  const take = (list: FlightResult[], n: number) => {
    for (const r of list) {
      if (keep.size >= max || n <= 0) break;
      if (!keep.has(r.id)) {
        keep.set(r.id, r);
        n--;
      }
    }
  };
  const by = (key: (r: FlightResult) => number | null) =>
    results
      .map((r) => ({ r, k: key(r) }))
      .filter((x): x is { r: FlightResult; k: number } => x.k !== null)
      .sort((a, b) => a.k - b.k)
      .map((x) => x.r);
  take(by(usdOf), Math.ceil(max / 2));
  take(by((r) => longestLayoverMinutes(r)), Math.ceil(max / 4));
  take(by((r) => r.outbound.durationMinutes ?? null), max);
  take(by(usdOf), max);
  return [...keep.values()].sort((a, b) => usdOf(a) - usdOf(b));
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : []);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** El formulario equivalente a lo que buscó el agente (para elegir celdas o días). */
export function formFromDisplay(d: ToolDisplay): FlightFormValues {
  const p = d.params;
  const origins = list(p.origins ?? p.origin);
  const destinations = list(p.destinations ?? p.destination);
  const common: FlightFormValues = {
    ...BASE_FORM,
    origin: origins.join(", "),
    destination: destinations.join(", "),
    departureDate: str(p.departureDate) || str(p.startDate),
    adults: num(p.adults, 1),
    children: num(p.children, 0),
    infantsInSeat: num(p.infantsInSeat, 0),
    infantsOnLap: num(p.infantsOnLap, 0),
    cabinClass: (str(p.cabinClass) || "economy") as FlightFormValues["cabinClass"],
    maxStops: typeof p.maxStops === "number" ? p.maxStops : null,
    market: str(p.market) || BASE_FORM.market,
  };
  if (d.kind === "grid") {
    return {
      ...common,
      mode: "calendar",
      roundTrip: true,
      calMode: "month",
      returnDate: "",
      windowDays: num(p.windowDays, BASE_FORM.windowDays),
      nightsMin: num(p.nightsMin, BASE_FORM.nightsMin),
      nightsMax: num(p.nightsMax, BASE_FORM.nightsMax),
    };
  }
  if (d.kind === "calendar") {
    const ret = str(p.returnDate);
    return { ...common, mode: "calendar", roundTrip: !!ret, calMode: "flex", returnDate: ret, calendarDays: num(p.days, 30) };
  }
  const dates = list(p.departureDates);
  // Ida y vuelta por días (nights): el formulario no tiene esa ventana; muestra la primera salida
  // con su vuelta (el resto de las salidas está en los resultados de la pestaña).
  const nights = typeof p.nights === "number" ? p.nights : undefined;
  const ret = str(p.returnDate) || (nights !== undefined && dates[0] ? shiftDate(dates[0], nights) : "");
  return {
    ...common,
    mode: "search",
    roundTrip: !!ret,
    returnDate: ret,
    ...(dates.length > 1 && nights === undefined ? { departureDates: dates } : {}),
  };
}

/** Una tarjeta del chat: la fila y por qué quedó (el ranking que la eligió). */
export interface RecommendedPick {
  label: string;
  row: OptionRow;
}

/** Tarjetas que quedan en el chat: la primera de cada ranking, sin repetir (hasta `max`). */
export function recommendedPicks(rankings: Ranking[], discarded: string[] = [], max = 3): RecommendedPick[] {
  const out: RecommendedPick[] = [];
  const live = rankings.map((r) => ({ title: r.title, rows: r.rows.filter((x) => !discarded.includes(x.id)) }));
  // La mejor de cada ranking (si dos rankings eligen la misma, una tarjeta con los dos rótulos)…
  for (const r of live) {
    const row = r.rows[0];
    if (!row) continue;
    const twin = out.find((p) => p.row.id === row.id);
    if (twin) twin.label = `${twin.label} · ${r.title}`;
    else if (out.length < max) out.push({ label: r.title, row });
  }
  // …y si sobra lugar, las siguientes, en el orden de los rankings.
  for (let depth = 1; depth < 3 && out.length < max; depth++) {
    for (const r of live) {
      const row = r.rows[depth];
      if (row && out.length < max && !out.some((p) => p.row.id === row.id)) out.push({ label: r.title, row });
    }
  }
  return out;
}
