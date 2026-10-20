/**
 * Adaptadores: construyen `ScoreCandidate` (lo que el motor scorea) desde el
 * dominio (FlightResult, y opcionalmente un hotel del paquete). PURO: no toca red
 * ni config. El precio se toma YA normalizado a USD (`priceUsd`, puesto por el
 * decorador central `annotate`); si no hay USD, el candidato no es comparable → null.
 */

import { flightQualityOf } from "@/lib/flights/cellQuality";
import { longestLayoverMinutes } from "@/lib/flights/itinerary";
import { riskLevelOf, type TripStructure } from "@/lib/flights/tripStructure";
import type { FlightResult } from "@/lib/flights/types";
import type { ScoreCandidate } from "./types";

/** USD de un FlightResult: `priceUsd` si está; si no, `price` cuando la moneda es USD. */
function flightUsd(r: FlightResult): number | null {
  if (typeof r.priceUsd === "number") return r.priceUsd;
  const cur = (r.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? r.price : null;
}

/** Escala más larga en horas (2 decimales); 0 si es directo; null si falta el dato. */
function layoverHours(r: FlightResult): number | null {
  const m = longestLayoverMinutes(r);
  return m === null ? null : Math.round((m / 60) * 100) / 100;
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
    longestLayoverHours: layoverHours(r),
    hotelStars: hotel?.stars ?? undefined,
    hotelPriceUsd: hotelUsd ?? undefined,
    confidence: r.confidence,
    hasCheckedBag: Boolean(r.bags?.checked && r.bags.checked > 0),
  };
}

/**
 * Construye un candidato desde una TripStructure (F6). El precio es el TOTAL de
 * la estructura y la duración/escalas salen del peor tramo — una combinación no es
 * "mejor" que su tramo más flojo.
 *
 * Trae `riskLevel`, que es lo que permite que una combinación barata pero riesgosa
 * pierda de forma explicable en vez de ganar solo por precio.
 */
export function candidateFromStructure(s: TripStructure): ScoreCandidate | null {
  if (s.legs.length === 0) return null;

  const qualities = s.legs.map((l) => flightQualityOf(l.offer));
  const durations = qualities.map((q) => q.durationMinutes).filter((d): d is number => d !== null);
  // La espera más larga de toda la combinación (incluye los tramos sueltos).
  const layovers = s.legs.map((l) => layoverHours(l.offer));

  return {
    id: s.id,
    priceUsd: s.totalUsd,
    // Suma de duraciones: el viaje entero, no un tramo.
    durationMinutes: durations.length === qualities.length ? durations.reduce((a, b) => a + b, 0) : null,
    stops: qualities.reduce((acc, q) => acc + q.stops, 0),
    overnight: qualities.some((q) => q.overnight),
    selfTransfer: s.conditions.selfTransfer,
    longestLayoverHours: layovers.some((h) => h === null) ? null : Math.max(0, ...(layovers as number[])),
    riskLevel: riskLevelOf(s),
    // Una estructura con un tramo sin verificar NO es un precio confirmado.
    confidence: s.sellable ? "confirmed" : "estimated",
    hasCheckedBag: Boolean(s.conditions.bags?.checked && s.conditions.bags.checked > 0),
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
