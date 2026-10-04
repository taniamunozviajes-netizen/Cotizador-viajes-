/**
 * Calendario de precios con itamx (ITA Matrix), vía el endpoint `/calendar` del
 * sidecar (que usa `itamx flex`: un Matrix search por fecha, en paralelo).
 *
 * Es una fuente de REFERENCIA (no reservable). OJO: es LENTO (varios minutos para
 * 30 días) y sale en la moneda por defecto de itamx (flex no acepta --currency ni
 * --sales-city). Se usa para ver qué FECHA es más barata; para cotizar/emitir se
 * hace después una búsqueda normal (Ignav) de ese día.
 */

import { itamxConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { shiftDate } from "../cheapest";
import { resolveSalesCity } from "../pos";
import type { CalendarDay, FlightCalendarResult } from "../calendar";
import type { DiscoveryPriceRow } from "../discovery";
import type { FlightResult, FlightSearchParams } from "../types";
import { mockItamxSearch } from "./itamxMock";

interface CalendarRow {
  date: string;
  price: number;
  currency?: string | null;
  carrier?: string | null;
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
    id: `itamx-cal-${date}`,
    provider: "itamx",
    bookable: false,
    ignavId: "",
    price: row.price,
    currency,
    cabinClass: params.cabinClass,
    outbound: {
      carrier: row.carrier ? String(row.carrier) : "—",
      durationMinutes: null,
      stops: 0,
      segments: [
        {
          from: params.origin,
          to: params.destination,
          departsAt: `${date}T00:00:00`,
          arrivesAt: "",
          carrier: row.carrier ? String(row.carrier) : "",
        },
      ],
    },
    inbound: null,
    bookingUrl: "",
    priceBreakdown: { net: row.price, gross: row.price, markup: 0, markupPercent: 0, currency },
  };
}

/** Genera filas de calendario mock (dev sin sidecar): usa el mock de itamx por día. */
function mockRows(params: FlightSearchParams, days: number): CalendarRow[] {
  const rows: CalendarRow[] = [];
  for (let i = 0; i < days; i++) {
    const date = shiftDate(params.departureDate, i);
    const dayParams: FlightSearchParams = {
      ...params,
      departureDate: date,
      returnDate: params.returnDate ? shiftDate(params.returnDate, i) : undefined,
    };
    const results = mockItamxSearch(dayParams);
    if (results.length) {
      const cheapest = results.reduce((m, r) => (r.price < m.price ? r : m));
      rows.push({ date, price: cheapest.price, currency: cheapest.currency, carrier: cheapest.outbound.carrier });
    }
  }
  return rows;
}

/**
 * Llama a `/calendar` del sidecar con startDate/days/stayDays EXPLÍCITOS. Base
 * compartida por el calendario 1-D (`fetchRows`) y el sweep del mes.
 */
async function fetchCalendar(
  params: FlightSearchParams,
  startDate: string,
  days: number,
  stayDays: number | undefined,
): Promise<CalendarRow[]> {
  const cfg = itamxConfig();
  // El calendario de itamx es lento: timeout amplio, escalado a la cantidad de días.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(120_000, days * 12_000));
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/calendar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: params.origin,
        destination: params.destination,
        startDate,
        days,
        cabinClass: params.cabinClass,
        maxStops: params.maxStops ?? undefined,
        stayDays,
        adults: params.adults,
        currency: params.currency,
        // Punto de venta (POS): override manual (env/panel) o derivado del market
        // del selector de región. Mantiene la MISMA región que Ignav/gflights.
        salesCity: resolveSalesCity(cfg.salesCity, params.market) || undefined,
      }),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    throw new ApiError("sidecar_unreachable", "No se pudo conectar con el sidecar de itamx.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new ApiError("itamx_error", `El sidecar de itamx respondió ${res.status}`, res.status);
  }
  const data = (await res.json()) as { days?: CalendarRow[] };
  return Array.isArray(data.days) ? data.days : [];
}

/** Trae las filas del sidecar (o el mock) para el rango pedido. */
async function fetchRows(params: FlightSearchParams, days: number): Promise<CalendarRow[]> {
  const cfg = itamxConfig();
  if (cfg.useMock) return mockRows(params, days);
  const stayDays = params.returnDate
    ? daysBetween(params.departureDate, params.returnDate)
    : undefined;

  // Round-trip con estadía fija: usá el calendario NATIVO (1 llamada cubre todo
  // el rango de fechas de salida), reproyectado a filas por fecha. Si falla, cae
  // al loop viejo (`/calendar`) abajo.
  if (stayDays && stayDays > 0) {
    try {
      const native = await itamxCalendarNative(params, params.departureDate, days, [stayDays]);
      if (native.length > 0) {
        const byDate = new Map<string, CalendarRow>();
        for (const r of native) {
          const prev = byDate.get(r.departureDate);
          if (!prev || r.price < prev.price) {
            byDate.set(r.departureDate, { date: r.departureDate, price: r.price, currency: r.currency });
          }
        }
        return [...byDate.values()];
      }
    } catch {
      // nativo no disponible → loop viejo abajo
    }
  }

  return fetchCalendar(params, params.departureDate, days, stayDays);
}

/**
 * Fila cruda del calendario NATIVO de ITA (`/calendar-native`): (salida, noches)
 * → precio, en UNA sola llamada para toda la ventana × rango de noches.
 */
interface NativeRow {
  departureDate: string;
  nights: number;
  price: number;
  currency?: string | null;
  overnight?: boolean;
}

/**
 * Calendario NATIVO de ITA: mes × rango de noches en UNA llamada (summarizer
 * `calendar`). Reemplaza el loop de N búsquedas por día. Devuelve las filas
 * `(salida, noches) → precio` de referencia listas para la grilla de descubrimiento.
 * Ver PLAN-ITA-CALENDAR-NATIVO.md. Lanza si el sidecar no responde/erra (para que
 * el llamador pueda caer al sweep viejo).
 */
export async function itamxCalendarNative(
  params: FlightSearchParams,
  startDate: string,
  windowDays: number,
  nights: number[],
): Promise<DiscoveryPriceRow[]> {
  if (nights.length === 0) return [];
  const cfg = itamxConfig();
  const nightsMin = nights[0];
  const nightsMax = nights[nights.length - 1];
  // endDate cubre toda la ventana de salida (un día de más es inofensivo: la
  // grilla ignora filas fuera de sus ejes).
  const endDate = shiftDate(startDate, Math.max(1, windowDays));

  const controller = new AbortController();
  // Una llamada al sidecar, que parte la ventana en tramos de 3 días en paralelo
  // (ITA deja fechas vacías en ventanas largas). ~50 s para un mes.
  const timer = setTimeout(() => controller.abort(), 120_000);
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/calendar-native`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: params.origin,
        destination: params.destination,
        startDate,
        endDate,
        nightsMin,
        nightsMax,
        cabinClass: params.cabinClass,
        maxStops: params.maxStops ?? undefined,
        // Todos los pasajeros: el sidecar devuelve el TOTAL del grupo (ITA informa
        // el precio por pasajero), comparable con la verificación vendible.
        adults: params.adults,
        children: params.children,
        infantsInSeat: params.infantsInSeat,
        infantsOnLap: params.infantsOnLap,
        currency: params.currency,
        salesCity: resolveSalesCity(cfg.salesCity, params.market) || undefined,
      }),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    throw new ApiError("sidecar_unreachable", "No se pudo conectar con el sidecar de itamx.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new ApiError("itamx_error", `El sidecar de itamx (calendar-native) respondió ${res.status}`, res.status);
  }
  const data = (await res.json()) as { rows?: NativeRow[]; error?: string };
  if (data.error) {
    throw new ApiError("itamx_error", `itamx calendar-native: ${data.error}`);
  }
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return rows
    .filter((r) => r.price > 0 && r.departureDate && typeof r.nights === "number")
    .map<DiscoveryPriceRow>((r) => ({
      departureDate: r.departureDate.slice(0, 10),
      nights: r.nights,
      price: r.price,
      currency: r.currency ?? params.currency,
      overnight: r.overnight,
      source: "itamx",
    }));
}

/**
 * Sweep "mes × noches" con ITA Matrix. Preferí el calendario NATIVO (1 llamada
 * cubre toda la ventana × rango de noches — ver `itamxCalendarNative`); si falla
 * o no trae filas, cae al loop viejo (`/calendar`: 1 búsqueda por día por noche,
 * lento pero robusto). En paralelo por noche; tolera las que fallan.
 */
export async function itamxDurationSweep(
  params: FlightSearchParams,
  startDate: string,
  windowDays: number,
  nights: number[],
): Promise<DiscoveryPriceRow[]> {
  if (nights.length === 0) return [];
  const cfg = itamxConfig();

  // Preferí el nativo (1 llamada). Solo cae al loop viejo si falla o viene vacío.
  if (!cfg.useMock) {
    try {
      const native = await itamxCalendarNative(params, startDate, windowDays, nights);
      if (native.length > 0) return native;
    } catch {
      // nativo no disponible → loop viejo abajo
    }
  }

  if (cfg.useMock) {
    const rows: DiscoveryPriceRow[] = [];
    for (let i = 0; i < Math.max(1, windowDays); i++) {
      const dep = shiftDate(startDate, i);
      for (const n of nights) {
        const res = mockItamxSearch({ ...params, departureDate: dep, returnDate: shiftDate(dep, n) });
        if (res.length) {
          const cheapest = res.reduce((m, r) => (r.price < m.price ? r : m));
          rows.push({ departureDate: dep, nights: n, price: cheapest.price, currency: cheapest.currency });
        }
      }
    }
    return rows;
  }

  const settled = await Promise.allSettled(
    nights.map(async (n) => {
      const rows = await fetchCalendar(params, startDate, windowDays, n);
      return rows
        .filter((r) => r.price > 0 && r.date)
        .map<DiscoveryPriceRow>((r) => ({
          departureDate: r.date.slice(0, 10),
          nights: n,
          price: r.price,
          currency: r.currency ?? params.currency,
        }));
    }),
  );

  const out: DiscoveryPriceRow[] = [];
  for (const r of settled) if (r.status === "fulfilled") out.push(...r.value);
  return out;
}

/**
 * Calendario de precios de N días con ITA Matrix. Devuelve las celdas en ORDEN
 * DE FECHA (para pintar el heatmap) y marca la fecha/precio más barato.
 */
export async function itamxCalendar(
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
