/**
 * Matriz de precios IDA×VUELTA con gflights (Google Flights, API interna) vía el
 * endpoint `/matrix` del sidecar (que usa `fli` SearchDates con `duration`).
 *
 * Fuente de REFERENCIA (no reservable): sirve para ver qué PAR (ida, vuelta) es
 * más barato; para cotizar/emitir se hace después una búsqueda normal (Ignav) de
 * esas fechas. Función independiente y testeable (mock incluido).
 */

import { gflightsConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { shiftDate } from "../cheapest";
import {
  assembleMatrix,
  buildDateWindow,
  type FlightMatrixResult,
  type MatrixPriceRow,
} from "../matrix";
import type { DiscoveryPriceRow } from "../discovery";
import type { FlightSearchParams } from "../types";

/** Hoy en YYYY-MM-DD (UTC), para no ofrecer fechas de ida pasadas. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Precio mock determinista para un par (ida, vuelta), en el rango de referencia. */
function mockPrice(params: FlightSearchParams, out: string, ret: string): number {
  let h = 0;
  const s = `gfm-${params.origin}-${params.destination}-${out}-${ret}`;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  const base = 380 + (Math.abs(h) % 240);
  return base;
}

/** Filas de precios mock (dev sin sidecar). */
function mockRows(
  params: FlightSearchParams,
  outboundDates: string[],
  returnDates: string[],
): MatrixPriceRow[] {
  const rows: MatrixPriceRow[] = [];
  for (const out of outboundDates) {
    for (const ret of returnDates) {
      if (ret <= out) continue;
      rows.push({ outboundDate: out, returnDate: ret, price: mockPrice(params, out, ret), currency: params.currency });
    }
  }
  return rows;
}

/** Trae las filas de la matriz del sidecar (1 llamada) o del mock. */
async function fetchRows(
  params: FlightSearchParams,
  outboundDates: string[],
  returnDates: string[],
): Promise<MatrixPriceRow[]> {
  const cfg = gflightsConfig();
  if (cfg.useMock) return mockRows(params, outboundDates, returnDates);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: params.origin,
        destination: params.destination,
        outboundDates,
        returnDates,
        cabinClass: params.cabinClass,
        adults: params.adults,
        currency: params.currency,
        market: params.market,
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
  const data = (await res.json()) as { cells?: MatrixPriceRow[] };
  return Array.isArray(data.cells) ? data.cells : [];
}

/**
 * Matriz de precios IDA×VUELTA. `outFlex`/`retFlex` = ± días alrededor de las
 * fechas base en cada eje (ej. 3 → grilla de hasta 7×7). Requiere returnDate.
 */
export async function gflightsMatrix(
  params: FlightSearchParams,
  outFlex: number,
  retFlex: number,
): Promise<FlightMatrixResult> {
  if (!params.returnDate) {
    throw new ApiError("bad_request", "La matriz ida×vuelta requiere fecha de vuelta.");
  }
  const outboundDates = buildDateWindow(params.departureDate, outFlex, todayUtc());
  const returnDates = buildDateWindow(params.returnDate, retFlex, params.departureDate);
  const rows = await fetchRows(params, outboundDates, returnDates);
  return assembleMatrix(
    params.departureDate,
    params.returnDate,
    outboundDates,
    returnDates,
    rows,
  );
}

// --- Sweep nativo para la forma "mes × noches" (Fase 1) --------------------
// Filas = ventana de salida hacia adelante (el mes); columnas = rango de noches
// EXPLÍCITO (ej. 7-10). Se resuelve con UNA llamada a `/price-graph` por cada
// valor de noches (fli `SearchDates(duration=n)` barre todo el rango de salida en
// una sola llamada) → cubrir 30 días × 7-10 noches = 4 llamadas, no 120.

interface PriceGraphRow {
  date: string;
  price: number;
  currency?: string | null;
}

/** Precios mock del sweep (dev sin sidecar): reusa el hash determinista de la matriz. */
function mockSweep(
  params: FlightSearchParams,
  startDate: string,
  windowDays: number,
  nights: number[],
): DiscoveryPriceRow[] {
  const floor = todayUtc();
  const rows: DiscoveryPriceRow[] = [];
  for (let i = 0; i < Math.max(1, windowDays); i++) {
    const dep = shiftDate(startDate, i);
    if (dep < floor) continue;
    for (const n of nights) {
      const ret = shiftDate(dep, n);
      rows.push({ departureDate: dep, nights: n, price: mockPrice(params, dep, ret), currency: params.currency });
    }
  }
  return rows;
}

/** Una llamada `/price-graph` con `stayDays=n` → filas (fecha de salida, precio). */
async function fetchPriceGraph(
  params: FlightSearchParams,
  startDate: string,
  endDate: string,
  stayDays: number,
): Promise<PriceGraphRow[]> {
  const cfg = gflightsConfig();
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
        startDate,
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
    throw new ApiError("sidecar_unreachable", "No se pudo conectar con el sidecar de Google Flights.");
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
  const data = (await res.json()) as { days?: PriceGraphRow[] };
  return Array.isArray(data.days) ? data.days : [];
}

/**
 * Sweep "mes × noches": para una ventana de salida `[startDate .. +windowDays]` y
 * un rango de noches explícito, devuelve las filas `(salida, noches) → precio` de
 * referencia. UNA llamada por valor de noches, en paralelo; tolera las que fallan.
 */
export async function gflightsDurationSweep(
  params: FlightSearchParams,
  startDate: string,
  windowDays: number,
  nights: number[],
): Promise<DiscoveryPriceRow[]> {
  if (nights.length === 0) return [];
  const cfg = gflightsConfig();
  if (cfg.useMock) return mockSweep(params, startDate, windowDays, nights);

  const endDate = shiftDate(startDate, Math.max(1, windowDays) - 1);
  const settled = await Promise.allSettled(
    nights.map(async (n) => {
      const days = await fetchPriceGraph(params, startDate, endDate, n);
      return days
        .filter((d) => d.price > 0 && d.date)
        .map<DiscoveryPriceRow>((d) => ({
          departureDate: d.date.slice(0, 10),
          nights: n,
          price: d.price,
          currency: d.currency ?? params.currency,
        }));
    }),
  );

  const rows: DiscoveryPriceRow[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled") rows.push(...r.value);
  }
  return rows;
}
