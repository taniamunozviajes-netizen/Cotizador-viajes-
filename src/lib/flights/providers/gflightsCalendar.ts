/**
 * Calendario de precios con gflights (Google Flights, API interna), vía el
 * endpoint `/price-graph` del sidecar (que usa `fli dates`).
 *
 * VENTAJA CLAVE vs itamx/Ignav: trae la forma de precios de TODO el rango en UNA
 * sola llamada (gratis y en segundos), en vez de loopear una búsqueda por día. Es
 * el reemplazo barato del calendario que loopea Ignav (N requests pagos).
 *
 * Es una fuente de REFERENCIA (no reservable). Se usa para ver qué FECHA es más
 * barata; para cotizar/emitir se hace después una búsqueda normal (Ignav) de ese
 * día. Función independiente y testeable.
 */

import { gflightsConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { shiftDate } from "../cheapest";
import type { CalendarDay, FlightCalendarResult } from "../calendar";
import type { FlightResult, FlightSearchParams } from "../types";
import { mockGflightsSearch } from "./gflightsMock";

interface CalendarRow {
  date: string;
  price: number;
  currency?: string | null;
}

/** Días de diferencia entre dos fechas YYYY-MM-DD (para el largo del viaje). */
function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  const ms = Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad);
  return Math.round(ms / 86_400_000);
}

/** Construye un FlightResult mínimo de referencia para una celda del calendario. */
function refResult(
  params: FlightSearchParams,
  date: string,
  row: CalendarRow,
): FlightResult {
  const currency = row.currency ?? params.currency;
  return {
    id: `gflights-cal-${date}`,
    provider: "gflights",
    bookable: false,
    ignavId: "",
    price: row.price,
    currency,
    cabinClass: params.cabinClass,
    outbound: {
      carrier: "—",
      durationMinutes: null,
      stops: 0,
      segments: [
        {
          from: params.origin,
          to: params.destination,
          departsAt: `${date}T00:00:00`,
          arrivesAt: "",
          carrier: "",
        },
      ],
    },
    inbound: null,
    bookingUrl: "",
    priceBreakdown: { net: row.price, gross: row.price, markup: 0, markupPercent: 0, currency },
  };
}

/** Genera filas de calendario mock (dev sin sidecar): usa el mock de gflights por día. */
function mockRows(params: FlightSearchParams, days: number): CalendarRow[] {
  const rows: CalendarRow[] = [];
  for (let i = 0; i < days; i++) {
    const date = shiftDate(params.departureDate, i);
    const dayParams: FlightSearchParams = {
      ...params,
      departureDate: date,
      returnDate: params.returnDate ? shiftDate(params.returnDate, i) : undefined,
    };
    const results = mockGflightsSearch(dayParams);
    if (results.length) {
      const cheapest = results.reduce((m, r) => (r.price < m.price ? r : m));
      rows.push({ date, price: cheapest.price, currency: cheapest.currency });
    }
  }
  return rows;
}

/** Trae las filas del sidecar (o el mock) para el rango pedido, en 1 sola llamada. */
async function fetchRows(params: FlightSearchParams, days: number): Promise<CalendarRow[]> {
  const cfg = gflightsConfig();
  if (cfg.useMock) return mockRows(params, days);

  const endDate = shiftDate(params.departureDate, days - 1);
  const stayDays = params.returnDate
    ? daysBetween(params.departureDate, params.returnDate)
    : undefined;

  // El price-graph es rápido (1 llamada); timeout defensivo generoso igual.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/price-graph`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: params.origin,
        destination: params.destination,
        startDate: params.departureDate,
        endDate,
        cabinClass: params.cabinClass,
        adults: params.adults,
        currency: params.currency,
        market: params.market,
        stayDays,
      }),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    throw new ApiError(
      "sidecar_unreachable",
      "No se pudo conectar con el sidecar de Google Flights.",
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new ApiError(
      res.status === 429 ? "rate_limit" : "gflights_error",
      `El sidecar de Google Flights respondió ${res.status}`,
      res.status,
    );
  }
  const data = (await res.json()) as { days?: CalendarRow[] };
  return Array.isArray(data.days) ? data.days : [];
}

/**
 * Calendario de precios de N días con Google Flights (API interna). Devuelve las
 * celdas en ORDEN DE FECHA (para pintar el heatmap) y marca la fecha/precio más
 * barato.
 */
export async function gflightsCalendar(
  params: FlightSearchParams,
  days: number,
): Promise<FlightCalendarResult> {
  const rows = await fetchRows(params, days);
  const byDate = new Map(rows.map((r) => [r.date, r]));

  const cells: CalendarDay[] = [];
  for (let i = 0; i < days; i++) {
    const date = shiftDate(params.departureDate, i);
    const row = byDate.get(date);
    if (row && row.price > 0) {
      cells.push({
        date,
        offset: i,
        price: row.price,
        currency: row.currency ?? params.currency,
        result: refResult(params, date, row),
        empty: false,
      });
    } else {
      cells.push({ date, offset: i, price: null, currency: null, result: null, empty: true });
    }
  }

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
