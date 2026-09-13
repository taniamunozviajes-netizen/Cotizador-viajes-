/**
 * Filas de la comparación por destino (F4 del rediseño). PURO.
 *
 * Comparar es alinear columnas: cada destino es una fila y cada columna marca SU
 * ganador (más barato, más rápido, menos escalas, mejor hotel). No hay un "★" vago
 * sobre un destino: cada uno gana en lo que gana. El delta contra el más barato
 * evita que el vendedor tenga que restar.
 */

import type { DestinationRanking, ResearchChampion, ResearchDisplay } from "./researchPool";

export interface ComparisonRow {
  destination: string;
  totalUsd: number;
  /** Total − el total más bajo (0 para el más barato). */
  deltaUsd: number;
  flightUsd: number;
  hotelName: string | null;
  hotelStars: number | null;
  hotelUsd: number | null;
  stops: number;
  durationMinutes: number | null;
  departureDate?: string;
  nights?: number;
  opportunity: boolean;
  display?: ResearchDisplay;
  /** true si el total incluye el hotel (si no, es solo vuelo). */
  includesHotel: boolean;
  note?: string;
}

export type WinnerColumn = "total" | "flight" | "duration" | "stops" | "hotel";

export interface Comparison {
  rows: ComparisonRow[];
  /** Destino ganador por columna (ausente si no aplica o hay un solo destino). */
  winners: Partial<Record<WinnerColumn, string>>;
}

function argBest<T>(rows: T[], value: (r: T) => number | null, better: (a: number, b: number) => boolean): T | null {
  let best: T | null = null;
  let bestV: number | null = null;
  for (const r of rows) {
    const v = value(r);
    if (v == null) continue;
    if (bestV == null || better(v, bestV)) {
      best = r;
      bestV = v;
    }
  }
  return best;
}

export function buildComparison(champions: ResearchChampion[]): Comparison {
  const base = champions.map((c) => {
    const flightUsd = c.scored.candidate.priceUsd;
    const hotelUsd = c.hotel?.priceUsd ?? null;
    const totalUsd = c.totalUsd ?? flightUsd;
    return {
      destination: c.destination,
      totalUsd,
      deltaUsd: 0,
      flightUsd,
      hotelName: c.hotel?.hotelName ?? null,
      hotelStars: c.hotel?.stars ?? null,
      hotelUsd,
      stops: c.display?.stops ?? c.scored.candidate.stops,
      durationMinutes: c.display?.durationMinutes ?? c.scored.candidate.durationMinutes,
      departureDate: c.display?.departureDate,
      nights: c.display?.nights,
      opportunity: Boolean(c.opportunity),
      display: c.display,
      includesHotel: hotelUsd != null && c.totalUsd != null,
      note: c.currencyNote,
    } satisfies ComparisonRow;
  });

  const rows = [...base].sort((a, b) => a.totalUsd - b.totalUsd);
  const minTotal = rows[0]?.totalUsd ?? 0;
  for (const r of rows) r.deltaUsd = Math.round((r.totalUsd - minTotal) * 100) / 100;

  const winners: Comparison["winners"] = {};
  if (rows.length >= 2) {
    const lt = (a: number, b: number) => a < b;
    const gt = (a: number, b: number) => a > b;
    const total = argBest(rows, (r) => r.totalUsd, lt);
    const flight = argBest(rows, (r) => r.flightUsd, lt);
    const duration = argBest(rows, (r) => r.durationMinutes, lt);
    const stops = argBest(rows, (r) => r.stops, lt);
    const hotel = argBest(rows, (r) => r.hotelStars, gt);
    // Un "ganador" solo cuenta si no empata con todos (menos escalas cuando todos son directos no dice nada).
    const distinct = (value: (r: ComparisonRow) => number | null) =>
      new Set(rows.map(value).filter((v) => v != null)).size > 1;
    if (total) winners.total = total.destination;
    if (flight && distinct((r) => r.flightUsd)) winners.flight = flight.destination;
    if (duration && distinct((r) => r.durationMinutes)) winners.duration = duration.destination;
    if (stops && distinct((r) => r.stops)) winners.stops = stops.destination;
    if (hotel && distinct((r) => r.hotelStars)) winners.hotel = hotel.destination;
  }
  return { rows, winners };
}

export interface AlternativeRow {
  id: string;
  flightUsd: number;
  deltaUsd: number;
  stops: number;
  durationMinutes: number | null;
  display?: ResearchDisplay;
}

/** Alternativas de un destino (sin repetir la campeona), para filas anidadas. */
export function alternativesFor(
  destination: string,
  byDestination: DestinationRanking[],
  championId: string | undefined,
  limit = 3,
): AlternativeRow[] {
  const d = byDestination.find((x) => x.destination === destination);
  if (!d) return [];
  return d.ranking.ranked
    .filter((sc) => sc.candidate.id !== championId)
    .slice(0, limit)
    .map((sc) => ({
      id: sc.candidate.id,
      flightUsd: sc.candidate.priceUsd,
      deltaUsd: sc.deltaVsCheapestUsd,
      stops: d.display[sc.candidate.id]?.stops ?? sc.candidate.stops,
      durationMinutes: d.display[sc.candidate.id]?.durationMinutes ?? sc.candidate.durationMinutes,
      display: d.display[sc.candidate.id],
    }));
}
