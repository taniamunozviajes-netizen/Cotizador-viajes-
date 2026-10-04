/**
 * Calendario de precios con Skiplagged (endpoint flex.php) — fuente de
 * referencia GRATIS, en 1 sola llamada y sin auth.
 *
 * Trae la forma de precios de hasta 60 días para ver qué fecha conviene.
 * NO es reservable: se usa para pintar el heatmap de precios; para emitir
 * se busca después ese día con una fuente reservable (Ignav).
 *
 * Endpoint:
 *   GET {baseUrl}/flex.php?from&to&depart&counts[adults]
 *   resp: { depart: [ [ [fecha, null], [precioA, precioB] ] ], info: { from, to } }
 *
 * OJO:
 *   1. Precios vienen en CENTAVOS (47500 = USD 475). Se convierten con `centsToUnits`.
 *   2. Requiere BROWSER_UA; sin ese User-Agent la API responde 403.
 *   3. Si un día viene sin precio numérico o mal formado, se saltea.
 *
 * Devuelve un FlightCalendarResult compatible con el resto del sistema.
 */

import { skiplaggedConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { shiftDate } from "../cheapest";
import type { CalendarDay, FlightCalendarResult } from "../calendar";
import type { FlightResult, FlightSearchParams } from "../types";
import { httpJson } from "./kit/httpJson";
import { BROWSER_UA, centsToUnits, skiplaggedErrorCode } from "./skiplagged";

/** Parámetros mínimos para armar la query de flex.php. */
export interface FlexUrlParams {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  adults?: number;
}

/**
 * Diferencia en días entre dos fechas YYYY-MM-DD.
 * Si alguna no parsea, devuelve 0 defensivamente.
 */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  const ms = Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd);
  return Math.round(ms / 86_400_000);
}

/** Construye un FlightResult mínimo de referencia para una celda del calendario. */
function refResult(
  date: string,
  price: number,
  currency: string,
  origin: string,
  destination: string,
  cabinClass = "economy",
): FlightResult {
  return {
    id: `skiplagged-cal-${date}`,
    provider: "skiplagged",
    bookable: false,
    ignavId: "",
    price,
    currency,
    cabinClass,
    outbound: {
      carrier: "—",
      durationMinutes: null,
      stops: 0,
      segments: [
        {
          from: origin,
          to: destination,
          departsAt: `${date}T00:00:00`,
          arrivesAt: "",
          carrier: "—",
        },
      ],
    },
    inbound: null,
    bookingUrl:
      origin && destination
        ? `https://skiplagged.com/flights/${origin}/${destination}/${date}`
        : "",
    priceBreakdown: { net: price, gross: price, markup: 0, markupPercent: 0, currency },
  };
}

/** Arma la URL del endpoint flex.php. Codifica corchetes en counts[adults]. */
export function buildFlexUrl(
  params: FlexUrlParams | FlightSearchParams,
  baseUrl: string,
): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const q = new URLSearchParams({
    from: params.origin,
    to: params.destination,
    depart: params.departureDate,
    "counts[adults]": String(Math.max(1, params.adults ?? 1)),
  });
  if (params.returnDate) {
    q.set("return", params.returnDate);
  }
  return `${cleanBase}/flex.php?${q.toString()}`;
}

/**
 * Mapea la respuesta cruda de flex.php a FlightCalendarResult.
 *
 * Muy defensivo: si un elemento no tiene la forma esperada (array mal formado,
 * fecha que no parsea, precio no numérico o <= 0), se saltea para no meter
 * basura ni inventar tarifas en el calendario.
 */
export function mapSkiplaggedFlex(
  raw: unknown,
  baseDate: string,
  params?: Partial<FlightSearchParams>,
): FlightCalendarResult {
  const emptyResult: FlightCalendarResult = {
    days: [],
    cheapestDate: null,
    cheapestPrice: null,
    currency: null,
    baseDate,
    source: "skiplagged",
  };

  if (!raw || typeof raw !== "object" || !("depart" in raw)) {
    return emptyResult;
  }

  const root = raw as {
    depart?: unknown;
    info?: { from?: unknown[]; to?: unknown[] };
  };

  if (!Array.isArray(root.depart)) {
    return emptyResult;
  }

  let origin = params?.origin ?? "";
  let destination = params?.destination ?? "";
  if (!origin && Array.isArray(root.info?.from) && typeof root.info.from[1] === "string") {
    origin = root.info.from[1];
  }
  if (!destination && Array.isArray(root.info?.to) && typeof root.info.to[1] === "string") {
    destination = root.info.to[1];
  }
  const cabinClass = params?.cabinClass ?? "economy";

  const cells: CalendarDay[] = [];
  for (const item of root.depart) {
    if (!Array.isArray(item) || item.length < 2) continue;

    const datePart = item[0];
    const pricePart = item[1];
    if (!Array.isArray(datePart) || datePart.length < 1) continue;
    if (!Array.isArray(pricePart) || pricePart.length < 1) continue;

    const rawDate = datePart[0];
    if (typeof rawDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) continue;

    const [y, m, d] = rawDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() + 1 !== m ||
      dt.getUTCDate() !== d
    ) {
      continue;
    }

    // Precios: buscar valores numéricos finitos y positivos
    const validPrices = pricePart.filter(
      (p): p is number => typeof p === "number" && Number.isFinite(p) && p > 0,
    );
    if (validPrices.length === 0) continue;

    const minCentavos = Math.min(...validPrices);
    const price = centsToUnits(minCentavos);
    if (!(price > 0)) continue;

    const offset = daysBetween(baseDate, rawDate);

    cells.push({
      date: rawDate,
      offset,
      price,
      currency: "USD",
      result: refResult(rawDate, price, "USD", origin, destination, cabinClass),
      empty: false,
    });
  }

  cells.sort((a, b) => a.date.localeCompare(b.date));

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
    currency: cheapestPrice !== null ? "USD" : null,
    baseDate,
    source: "skiplagged",
  };
}

/** Mock determinista de calendario (dev sin red). */
function mockSkiplaggedCalendar(
  params: FlightSearchParams,
  days = 30,
): FlightCalendarResult {
  const base = 480 + ((params.origin.charCodeAt(0) + params.destination.charCodeAt(0)) % 150);
  const cells: CalendarDay[] = [];
  for (let i = 0; i < days; i++) {
    const date = shiftDate(params.departureDate, i);
    const price = base + (i % 7) * 15;
    cells.push({
      date,
      offset: i,
      price,
      currency: "USD",
      result: refResult(date, price, "USD", params.origin, params.destination, params.cabinClass),
      empty: false,
    });
  }
  const min = Math.min(...cells.map((c) => c.price!));
  const minDay = cells.find((c) => c.price === min)!;
  return {
    days: cells,
    cheapestDate: minDay.date,
    cheapestPrice: min,
    currency: "USD",
    baseDate: params.departureDate,
    source: "skiplagged",
  };
}

/**
 * Consulta el calendario de precios de Skiplagged vía flex.php.
 * Si recibe `days`, acota la ventana devuelta a esa cantidad de días.
 */
export async function fetchSkiplaggedCalendar(
  params: FlightSearchParams,
  days?: number,
): Promise<FlightCalendarResult> {
  const cfg = skiplaggedConfig();
  if (cfg.useMock) {
    return mockSkiplaggedCalendar(params, days ?? 30);
  }

  const url = buildFlexUrl(params, cfg.baseUrl);
  let raw: unknown;
  try {
    raw = await httpJson<unknown>(url, {
      method: "GET",
      timeoutMs: cfg.timeoutMs,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "application/json",
      },
      provider: "skiplagged",
      errorCode: skiplaggedErrorCode,
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("skiplagged_error", "No se pudo consultar el calendario de Skiplagged.");
  }

  const res = mapSkiplaggedFlex(raw, params.departureDate, params);
  if (days && days > 0) {
    const filteredDays = res.days.filter((d) => d.offset >= 0 && d.offset < days);
    let cheapestDate: string | null = null;
    let cheapestPrice: number | null = null;
    for (const c of filteredDays) {
      if (c.price !== null && (cheapestPrice === null || c.price < cheapestPrice)) {
        cheapestPrice = c.price;
        cheapestDate = c.date;
      }
    }
    return {
      ...res,
      days: filteredDays,
      cheapestDate,
      cheapestPrice,
      currency: cheapestPrice !== null ? res.currency : null,
    };
  }
  return res;
}

export const skiplaggedCalendar = fetchSkiplaggedCalendar;
