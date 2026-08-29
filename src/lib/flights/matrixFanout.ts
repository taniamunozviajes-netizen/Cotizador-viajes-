/**
 * Fallback de la matriz IDA×VUELTA por FAN-OUT.
 *
 * Cuando no hay una fuente de matriz NATIVA disponible (LiteAPI matrix sin
 * "enablement", gflights caído por anti-bot), la grilla se arma buscando cada par
 * (ida, vuelta) con un FlightSearcher reservable (Ignav). Es el "loop pago": caro,
 * pero GARANTIZA precios reales hoy en vez de una grilla vacía. Para controlar
 * costo/latencia se capea la cantidad de pares, priorizando los más CERCANOS a las
 * fechas base (si hay que recortar, se conservan los más relevantes).
 *
 * Función pura respecto de la red: recibe el `searcher` por parámetro (testeable).
 */

import type { FlightSearcher } from "./cheapest";
import {
  assembleMatrix,
  buildDateWindow,
  type FlightMatrixResult,
  type MatrixPriceRow,
} from "./matrix";
import type { FlightSearchParams } from "./types";

/** Tope de pares a buscar (cada uno es un request pago a Ignav). */
export const DEFAULT_MATRIX_FANOUT_CAP = 30;

/** Hoy en YYYY-MM-DD (UTC). */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Índice de día (entero) de una fecha YYYY-MM-DD, para medir distancias. */
function dayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * Pares válidos (vuelta > ida) ordenados por cercanía a las fechas base
 * (|Δida| + |Δvuelta|), capeados a `cap`. Determinista ante empates (orden de
 * fecha) para que el cache sea estable.
 */
export function centeredPairs(
  outboundDates: string[],
  returnDates: string[],
  baseOutboundDate: string,
  baseReturnDate: string,
  cap: number,
): Array<{ outboundDate: string; returnDate: string }> {
  const bo = dayIndex(baseOutboundDate);
  const br = dayIndex(baseReturnDate);
  const pairs: Array<{ outboundDate: string; returnDate: string; dist: number }> = [];
  for (const o of outboundDates) {
    for (const r of returnDates) {
      if (r <= o) continue; // par inválido: vuelta no posterior a ida
      const dist = Math.abs(dayIndex(o) - bo) + Math.abs(dayIndex(r) - br);
      pairs.push({ outboundDate: o, returnDate: r, dist });
    }
  }
  pairs.sort(
    (a, b) =>
      a.dist - b.dist ||
      a.outboundDate.localeCompare(b.outboundDate) ||
      a.returnDate.localeCompare(b.returnDate),
  );
  return pairs.slice(0, cap).map(({ outboundDate, returnDate }) => ({ outboundDate, returnDate }));
}

/**
 * Arma la matriz buscando cada par (ida, vuelta) en paralelo con `searcher`.
 * `outFlex`/`retFlex` = ± días alrededor de las fechas base. Tolera pares que
 * fallan (allSettled). Requiere returnDate.
 */
export async function fanoutMatrix(
  searcher: FlightSearcher,
  params: FlightSearchParams,
  outFlex: number,
  retFlex: number,
  cap = DEFAULT_MATRIX_FANOUT_CAP,
): Promise<FlightMatrixResult> {
  const outboundDates = buildDateWindow(params.departureDate, outFlex, todayUtc());
  if (!params.returnDate) {
    // Sin vuelta no hay matriz: grilla coherente vacía (la ruta exige returnDate).
    return assembleMatrix(params.departureDate, params.departureDate, outboundDates, [], []);
  }
  const returnDates = buildDateWindow(params.returnDate, retFlex, params.departureDate);
  const pairs = centeredPairs(
    outboundDates,
    returnDates,
    params.departureDate,
    params.returnDate,
    cap,
  );

  const settled = await Promise.allSettled(
    pairs.map((p) =>
      searcher.search({ ...params, departureDate: p.outboundDate, returnDate: p.returnDate }),
    ),
  );

  const rows: MatrixPriceRow[] = [];
  settled.forEach((outcome, i) => {
    if (outcome.status !== "fulfilled" || outcome.value.length === 0) return;
    const cheapest = outcome.value.reduce((min, r) => (r.price < min.price ? r : min));
    rows.push({
      outboundDate: pairs[i].outboundDate,
      returnDate: pairs[i].returnDate,
      price: cheapest.price,
      currency: cheapest.currency,
    });
  });

  return assembleMatrix(params.departureDate, params.returnDate, outboundDates, returnDates, rows);
}
