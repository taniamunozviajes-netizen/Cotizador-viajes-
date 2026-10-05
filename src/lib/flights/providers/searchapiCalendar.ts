/**
 * Calendario "mes × noches" con SearchApi.io (`engine=google_flights_calendar`).
 *
 * Es el RESPALDO PAGO del calendario de Google Flights: se usa solo cuando el
 * camino directo (sidecar `fli`) falla o está bloqueado. Una llamada con rango de
 * ida y rango de vuelta devuelve todas las combinaciones (ida, vuelta) del rango;
 * la ventana de salida se parte en tramos y se llama una vez por tramo, con TOPE
 * de llamadas por grilla (cada una se paga).
 *
 *   GET {baseUrl}?engine=google_flights_calendar&flight_type=round_trip
 *       &departure_id&arrival_id&outbound_date&return_date
 *       &outbound_date_start&outbound_date_end&return_date_start&return_date_end
 *       &currency&gl&hl&travel_class&adults&children&stops?&api_key
 *   → { calendar: [{ departure, return, price } | { …, has_no_flights: true }] }
 */

import { searchApiConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { countRealCall } from "../metrics";
import { shiftDate } from "../cheapest";
import type { DiscoveryPriceRow } from "../discovery";
import type { FlightSearchParams } from "../types";
import { httpJson } from "./kit/httpJson";

/** Días de salida por llamada (el rango por defecto de la API es de una semana). */
export const SEARCHAPI_CALENDAR_CHUNK_DAYS = 7;

/** Tope de llamadas pagas por grilla. Configurable: `SEARCHAPI_CALENDAR_MAX_CALLS`. */
export function searchApiCalendarMaxCalls(): number {
  const n = Number(process.env.SEARCHAPI_CALENDAR_MAX_CALLS);
  return Number.isInteger(n) && n >= 0 ? n : 6;
}

const TRAVEL_CLASS: Record<string, string> = {
  economy: "economy",
  premium_economy: "premium_economy",
  business: "business",
  first: "first_class",
};
const STOPS = ["nonstop", "one_stop_or_fewer", "two_stops_or_fewer"];

function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** Tramos de salida `[desde, hasta]` que cubren la ventana, hasta `maxCalls`. */
export function calendarChunks(startDate: string, windowDays: number, maxCalls: number): Array<[string, string]> {
  const total = Math.max(1, windowDays);
  const out: Array<[string, string]> = [];
  for (let from = 0; from < total && out.length < maxCalls; from += SEARCHAPI_CALENDAR_CHUNK_DAYS) {
    const to = Math.min(total, from + SEARCHAPI_CALENDAR_CHUNK_DAYS) - 1;
    out.push([shiftDate(startDate, from), shiftDate(startDate, to)]);
  }
  return out;
}

/** URL de una llamada: salidas `[from, to]` × vueltas que cubren el rango de noches. */
export function buildSearchApiCalendarUrl(
  params: FlightSearchParams,
  from: string,
  to: string,
  nightsMin: number,
  nightsMax: number,
  baseUrl: string,
  key: string,
): string {
  const returnStart = shiftDate(from, nightsMin);
  const q = new URLSearchParams({
    engine: "google_flights_calendar",
    flight_type: "round_trip",
    departure_id: params.origin,
    arrival_id: params.destination,
    outbound_date: from,
    return_date: returnStart,
    outbound_date_start: from,
    outbound_date_end: to,
    return_date_start: returnStart,
    return_date_end: shiftDate(to, nightsMax),
    currency: params.currency,
    gl: (params.market || "us").toLowerCase(),
    hl: "en",
    travel_class: TRAVEL_CLASS[params.cabinClass] ?? "economy",
    adults: String(Math.max(1, params.adults)),
    api_key: key,
  });
  if (params.children > 0) q.set("children", String(params.children));
  if (params.infantsInSeat > 0) q.set("infants_in_seat", String(params.infantsInSeat));
  if (params.infantsOnLap > 0) q.set("infants_on_lap", String(params.infantsOnLap));
  if (params.maxStops != null && STOPS[params.maxStops]) q.set("stops", STOPS[params.maxStops]);
  return `${baseUrl}?${q.toString()}`;
}

/** Filas `(salida, noches) → precio` de una respuesta, solo las noches pedidas. */
export function mapSearchApiCalendar(raw: unknown, nights: readonly number[], currency: string): DiscoveryPriceRow[] {
  const list = (raw as { calendar?: unknown })?.calendar;
  if (!Array.isArray(list)) return [];
  const wanted = new Set(nights);
  const rows: DiscoveryPriceRow[] = [];
  for (const it of list as Array<Record<string, unknown>>) {
    const dep = typeof it.departure === "string" ? it.departure.slice(0, 10) : "";
    const ret = typeof it.return === "string" ? it.return.slice(0, 10) : "";
    const price = Number(it.price);
    if (!dep || !ret || !(price > 0)) continue;
    const n = daysBetween(dep, ret);
    if (!wanted.has(n)) continue;
    rows.push({ departureDate: dep, nights: n, price, currency, source: "searchapi" });
  }
  return rows;
}

/**
 * Sweep "mes × noches" pago. Una llamada por tramo de salida, en paralelo, hasta el
 * tope. Tolera tramos que fallan; si fallan TODOS, lanza la primera falla (cupo
 * agotado = `rate_limit`). Con tope 0 o sin key, lanza: el respaldo no está disponible.
 */
export async function searchApiDurationSweep(
  params: FlightSearchParams,
  startDate: string,
  windowDays: number,
  nights: number[],
  signal?: AbortSignal,
): Promise<DiscoveryPriceRow[]> {
  if (nights.length === 0) return [];
  const cfg = searchApiConfig();
  if (!cfg.key) throw new ApiError("invalid_api_key", "Falta configurar SEARCHAPI_KEY en el server.");
  const chunks = calendarChunks(startDate, windowDays, searchApiCalendarMaxCalls());
  if (chunks.length === 0) {
    throw new ApiError("disabled", "El respaldo pago del calendario está apagado (tope de llamadas en 0).");
  }
  const nightsMin = nights[0];
  const nightsMax = nights[nights.length - 1];

  const settled = await Promise.allSettled(
    chunks.map(async ([from, to]) => {
      countRealCall("searchapi");
      const raw = await httpJson<unknown>(
        buildSearchApiCalendarUrl(params, from, to, nightsMin, nightsMax, cfg.baseUrl, cfg.key),
        {
          method: "GET",
          timeoutMs: 30_000,
          signal,
          maxRetries: 0,
          provider: "searchapi",
          errorCode: (status) =>
            status === 401 ? "invalid_api_key" : status === 429 ? "rate_limit" : "searchapi_error",
        },
      );
      return mapSearchApiCalendar(raw, nights, params.currency);
    }),
  );

  const rows: DiscoveryPriceRow[] = [];
  for (const r of settled) if (r.status === "fulfilled") rows.push(...r.value);
  const failed = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed.length === settled.length) throw failed[0].reason;
  return rows;
}
