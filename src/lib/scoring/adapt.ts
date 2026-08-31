/**
 * Adaptadores: construyen `ScoreCandidate` (lo que el motor scorea) desde el
 * dominio (FlightResult, y opcionalmente un hotel del paquete). PURO: no toca red
 * ni config. El precio se toma YA normalizado a USD (`priceUsd`, puesto por el
 * decorador central `annotate`); si no hay USD, el candidato no es comparable → null.
 */

import { flightQualityOf } from "@/lib/flights/cellQuality";
import type { FlightResult } from "@/lib/flights/types";
import type { ScoreCandidate } from "./types";

/** USD de un FlightResult: `priceUsd` si está; si no, `price` cuando la moneda es USD. */
function flightUsd(r: FlightResult): number | null {
  if (typeof r.priceUsd === "number") return r.priceUsd;
  const cur = (r.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? r.price : null;
}

/** Parte de hotel de un paquete (ya en USD). El caller la arma/convierte. */
export interface HotelLeg {
  stars?: number | null;
  priceUsd?: number | null;
}

/**
 * Construye un candidato desde un vuelo (+ hotel opcional del paquete). Devuelve
 * null si el vuelo no tiene precio comparable en USD (no entra al ranking). Si hay
 * hotel, `priceUsd` del candidato es la suma vuelo+hotel (base de comparación del paquete).
 */
export function candidateFromFlight(r: FlightResult, hotel?: HotelLeg): ScoreCandidate | null {
  const fUsd = flightUsd(r);
  if (fUsd === null) return null;
  const q = flightQualityOf(r);
  const hotelUsd = typeof hotel?.priceUsd === "number" ? hotel.priceUsd : null;
  return {
    id: r.id,
    priceUsd: hotelUsd !== null ? Math.round((fUsd + hotelUsd) * 100) / 100 : fUsd,
    durationMinutes: q.durationMinutes,
    stops: q.stops,
    overnight: q.overnight,
    selfTransfer: q.selfTransfer,
    hotelStars: hotel?.stars ?? undefined,
    hotelPriceUsd: hotelUsd ?? undefined,
    confidence: r.confidence,
  };
}

/** Mapea una lista de vuelos a candidatos, descartando los no comparables (sin USD). */
export function candidatesFromFlights(results: FlightResult[]): ScoreCandidate[] {
  const out: ScoreCandidate[] = [];
  for (const r of results) {
    const c = candidateFromFlight(r);
    if (c) out.push(c);
  }
  return out;
}
