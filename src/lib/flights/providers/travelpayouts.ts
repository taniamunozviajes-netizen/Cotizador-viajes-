/**
 * Calendario de precios con Travelpayouts / Aviasales (Data API) — 2ª fuente de
 * "forma del mes", GRATIS y cacheada (~7 días del lado de Aviasales). NO es live:
 * son las tarifas más baratas vistas por fecha de salida; el precio exacto se
 * confirma en el click. Ver PLAN-PISO-PRE-IA-v2.md (Tanda 2).
 *
 * Endpoint:
 *   GET {baseUrl}/v1/prices/calendar?origin&destination&depart_date=YYYY-MM
 *       &currency&calendar_type=departure_date&token=...
 *   resp: { success, currency, data: { "YYYY-MM-DD": { price, airline,
 *           departure_at, return_at, transfers } } }
 *
 * Devuelve un FlightCalendarResult (misma interfaz que itamx/gflights), así entra
 * en la cascada de la ruta /calendar sin cambios de contrato.
 */

import { travelpayoutsConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { httpJson } from "./kit/httpJson";
import { throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { shiftDate } from "../cheapest";
import type { CalendarDay, FlightCalendarResult } from "../calendar";
import type { DiscoveryPriceRow } from "../discovery";
import type { FlightProvider, FlightResult, FlightSearchParams } from "../types";

interface TpEntry {
  price?: number;
  airline?: string;
  departure_at?: string;
  return_at?: string;
  transfers?: number;
}

/** Meses (YYYY-MM) que cubren [start .. start+days-1]. */
function monthsCovering(start: string, days: number): string[] {
  const months = new Set<string>();
  for (let i = 0; i < Math.max(1, days); i++) {
    months.add(shiftDate(start, i).slice(0, 7));
  }
  return [...months];
}

/** Construye un FlightResult mínimo de referencia para una celda del calendario. */
function refResult(
  params: FlightSearchParams,
  date: string,
  price: number,
  currency: string,
  entry: TpEntry,
): FlightResult {
  const carrier = entry.airline ? String(entry.airline) : "—";
  return {
    id: `travelpayouts-cal-${date}`,
    provider: "travelpayouts",
    bookable: false,
    ignavId: "",
    price,
    currency,
    cabinClass: params.cabinClass,
    outbound: {
      carrier,
      durationMinutes: null,
      stops: entry.transfers ?? 0,
      segments: [
        {
          from: params.origin,
          to: params.destination,
          departsAt: entry.departure_at ? String(entry.departure_at) : `${date}T00:00:00`,
          arrivesAt: "",
          carrier,
        },
      ],
    },
    inbound: null,
    bookingUrl: "",
    priceBreakdown: { net: price, gross: price, markup: 0, markupPercent: 0, currency },
  };
}

/** Trae el mapa fecha->entry para un mes. Tolera fallos (devuelve {}). */
async function fetchMonth(
  params: FlightSearchParams,
  month: string,
  cfg: ReturnType<typeof travelpayoutsConfig>,
  signal?: AbortSignal,
): Promise<Record<string, TpEntry>> {
  const q = new URLSearchParams({
    origin: params.origin,
    destination: params.destination,
    depart_date: month,
    currency: (params.currency || "USD").toLowerCase(),
    calendar_type: "departure_date",
    token: cfg.token,
  });
  const raw = await httpJson<{ data?: Record<string, TpEntry>; success?: boolean }>(
    `${cfg.baseUrl}/v1/prices/calendar?${q.toString()}`,
    {
      method: "GET",
      timeoutMs: 15_000,
      signal,
      maxRetries: 1,
      provider: "travelpayouts",
      errorCode: (status) => (status === 401 ? "invalid_api_key" : "travelpayouts_error"),
    },
  );
  const data = raw as { data?: Record<string, TpEntry>; success?: boolean };
  return data.data ?? {};
}

/**
 * Calendario de precios de N días con Travelpayouts. Devuelve las celdas en ORDEN
 * DE FECHA (para el heatmap) y marca la fecha/precio más barato. Días sin dato
 * quedan "empty" (Travelpayouts solo trae fechas con tarifa cacheada).
 */
export async function travelpayoutsCalendar(
  params: FlightSearchParams,
  days: number,
  signal?: AbortSignal,
): Promise<FlightCalendarResult> {
  throwIfAborted(signal);
  const cfg = travelpayoutsConfig();
  if (!cfg.useMock && !cfg.token) {
    throw new ApiError("invalid_api_key", "Falta configurar TRAVELPAYOUTS_TOKEN en el server.");
  }

  const start = params.departureDate;
  const byDate: Record<string, TpEntry> = {};
  if (cfg.useMock) {
    for (let i = 0; i < days; i += 3) {
      const d = shiftDate(start, i);
      byDate[d] = { price: 500 + i * 5, airline: "LA", transfers: i % 2 };
    }
  } else {
    const months = monthsCovering(start, days);
    const settled = await Promise.allSettled(months.map((m) => fetchMonth(params, m, cfg)));
    for (const r of settled) if (r.status === "fulfilled") Object.assign(byDate, r.value);
  }

  const currency = params.currency;
  const cells: CalendarDay[] = [];
  for (let i = 0; i < days; i++) {
    const date = shiftDate(start, i);
    const entry = byDate[date];
    const price = entry && typeof entry.price === "number" && entry.price > 0 ? entry.price : null;
    if (price !== null) {
      cells.push({
        date,
        offset: i,
        price,
        currency,
        result: refResult(params, date, price, currency, entry as TpEntry),
        empty: false,
      });
    } else {
      cells.push({ date, offset: i, price: null, currency: null, result: null, empty: true });
    }
  }

  let cheapestDate: string | null = null;
  let cheapestPrice: number | null = null;
  for (const c of cells) {
    if (c.price !== null && (cheapestPrice === null || c.price < cheapestPrice)) {
      cheapestPrice = c.price;
      cheapestDate = c.date;
    }
  }

  return {
    days: cells,
    cheapestDate,
    cheapestPrice,
    currency: cheapestPrice !== null ? currency : null,
    baseDate: start,
  };
}

/**
 * Grilla de duración (salida × noches) para Travelpayouts.
 * Proyecta el calendario de salidas a cada duración solicitada.
 */
export async function travelpayoutsDurationSweep(
  params: FlightSearchParams,
  startDate: string,
  windowDays: number,
  nights: number[],
  signal?: AbortSignal,
): Promise<DiscoveryPriceRow[]> {
  if (nights.length === 0 || windowDays <= 0) return [];
  const cal = await travelpayoutsCalendar(
    { ...params, departureDate: startDate },
    windowDays,
    signal,
  );
  const rows: DiscoveryPriceRow[] = [];
  for (const day of cal.days) {
    if (day.price != null && day.price > 0) {
      for (const n of nights) {
        rows.push({
          departureDate: day.date,
          nights: n,
          price: day.price,
          currency: day.currency ?? params.currency ?? "USD",
          stops: day.result?.outbound.stops,
          source: "travelpayouts",
        });
      }
    }
  }
  return rows;
}

export const travelpayoutsProvider: FlightProvider = {
  id: "travelpayouts",
  label: "Travelpayouts",
  bookable: false,
  capabilities: {
    priceCalendar: true,
    nativeMatrix: false,
    reservableSearch: false,
    bookingLinks: false,
    posGranularity: "none",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 6,
  },
  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    const cal = await travelpayoutsCalendar(params, 1, ctx?.signal);
    const first = cal.days[0]?.result;
    return first ? [first] : [];
  },
};

