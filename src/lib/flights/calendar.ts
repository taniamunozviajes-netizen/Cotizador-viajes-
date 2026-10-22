/**
 * Calendario de precios de vuelos (30 días).
 *
 * Ignav no tiene endpoint de calendario/matrix, y el matrix de LiteAPI no está
 * habilitado en la cuenta (403) y sólo cubre ±1-3 días. Así que construimos un
 * calendario propio: loopeamos search_flights sobre N días CONSECUTIVOS desde la
 * fecha base, en paralelo (Ignav no tiene rate limit), y devolvemos el precio más
 * barato de cada día en ORDEN DE FECHA para poder pintar un calendario/heatmap.
 *
 * Es una función independiente y testeable (recibe el client por parámetro).
 * OJO: dispara N requests pagos a Ignav — en la UI es una opción explícita.
 */

import type { FlightSearcher } from "./cheapest";
import { shiftDate } from "./cheapest";
import type { FlightResult, FlightSearchParams } from "./types";

/** Una celda del calendario: el mejor precio de un día puntual. */
export interface CalendarDay {
  /** Fecha de ida (YYYY-MM-DD). */
  date: string;
  /** Offset en días respecto de la fecha base. */
  offset: number;
  /** Precio más barato ese día, o null si no hubo resultados / falló. */
  price: number | null;
  currency: string | null;
  /** Itinerario más barato de ese día (null si no hay). */
  result: FlightResult | null;
  /** true si la búsqueda de ese día falló o no tuvo resultados. */
  empty: boolean;
  /** Calendario de varias fuentes: el precio de cada una ese día (USD). */
  references?: Record<string, number>;
  /** Fuente del precio del día (la más barata). */
  source?: string;
}

export interface FlightCalendarResult {
  /** Celdas en ORDEN DE FECHA (no por precio). */
  days: CalendarDay[];
  /** Fecha más barata de todo el calendario (null si nada tuvo precio). */
  cheapestDate: string | null;
  /** Precio más barato global. */
  cheapestPrice: number | null;
  currency: string | null;
  /** Fecha base (primer día del calendario). */
  baseDate: string;
  /**
   * Fuente que produjo el calendario: "gflights"/"itamx" (referencia) o "ignav"
   * (loop pago reservable). Lo setea la ruta; sirve para avisar en la UI. Opcional.
   */
  source?: string;
  /** Calendario de varias fuentes: qué respondió cada una (ok, vacío, falló). */
  attempts?: CalendarAttempt[];
}

/** Lo que respondió una fuente de un calendario de varias fuentes. */
export interface CalendarAttempt {
  id: string;
  status: "ok" | "empty" | "failed" | "skipped" | "timeout" | "pending";
  ms: number | null;
  /** Días con precio. */
  days?: number;
  message?: string;
}

/**
 * Une calendarios de REFERENCIA de varias fuentes (ITA, Google): cada día queda con el
 * precio más bajo (en USD) y el de cada fuente en `references`. Ninguno es reservable.
 * `toUsd` convierte (precio, moneda) a USD; null si no se puede.
 */
export function mergeCalendars(
  list: Array<{ id: string; cal: FlightCalendarResult }>,
  baseDate: string,
  days: number,
  toUsd: (price: number, currency: string | null) => number | null,
): FlightCalendarResult {
  const byDate = new Map(list.flatMap(({ id, cal }) => cal.days.filter((d) => d.price !== null).map((d) => [`${id}|${d.date}`, d] as const)));
  const out: CalendarDay[] = buildForwardDates(baseDate, days).map((date, offset) => {
    const references: Record<string, number> = {};
    let best: { id: string; day: CalendarDay; usd: number } | null = null;
    for (const { id } of list) {
      const day = byDate.get(`${id}|${date}`);
      const usd = day && day.price !== null ? toUsd(day.price, day.currency) : null;
      if (!day || usd === null) continue;
      references[id] = Math.round(usd * 100) / 100;
      if (!best || usd < best.usd) best = { id, day, usd };
    }
    if (!best) return { date, offset, price: null, currency: null, result: null, empty: true };
    return { date, offset, price: Math.round(best.usd * 100) / 100, currency: "USD", result: best.day.result, empty: false, references, source: best.id };
  });
  const cheapest = out.reduce<CalendarDay | null>((m, d) => (d.price !== null && (!m || d.price < (m.price as number)) ? d : m), null);
  return {
    days: out,
    cheapestDate: cheapest?.date ?? null,
    cheapestPrice: cheapest?.price ?? null,
    currency: cheapest ? "USD" : null,
    baseDate,
    source: list.map((x) => x.id).join("+") || undefined,
  };
}

/** Genera `days` fechas consecutivas desde `base` (incluida) hacia adelante. */
export function buildForwardDates(base: string, days: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < days; i++) out.push(shiftDate(base, i));
  return out;
}

/**
 * Construye el calendario de precios: para cada uno de los `days` días desde
 * params.departureDate, busca el vuelo más barato. En round-trip, desplaza la
 * fecha de vuelta la misma cantidad de días para mantener la duración del viaje.
 */
export async function findFlightCalendar(
  client: FlightSearcher,
  params: FlightSearchParams,
  days: number,
): Promise<FlightCalendarResult> {
  const dates = buildForwardDates(params.departureDate, days);

  const searches = dates.map((departureDate, offset) => {
    const searchParams: FlightSearchParams = {
      ...params,
      departureDate,
      returnDate: params.returnDate ? shiftDate(params.returnDate, offset) : undefined,
    };
    return client.search(searchParams);
  });

  const settled = await Promise.allSettled(searches);

  const cells: CalendarDay[] = settled.map((outcome, offset) => {
    const date = dates[offset];
    if (outcome.status === "rejected" || outcome.value.length === 0) {
      return { date, offset, price: null, currency: null, result: null, empty: true };
    }
    const cheapest = outcome.value.reduce((min: FlightResult, r: FlightResult) =>
      r.price < min.price ? r : min,
    );
    return {
      date,
      offset,
      price: cheapest.price,
      currency: cheapest.currency,
      result: cheapest,
      empty: false,
    };
  });

  let cheapestDate: string | null = null;
  let cheapestPrice: number | null = null;
  let currency: string | null = null;
  for (const c of cells) {
    if (c.price !== null && (cheapestPrice === null || c.price < cheapestPrice)) {
      cheapestPrice = c.price;
      cheapestDate = c.date;
      currency = c.currency;
    }
  }

  return { days: cells, cheapestDate, cheapestPrice, currency, baseDate: params.departureDate };
}
