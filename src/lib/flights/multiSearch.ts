/**
 * Búsqueda combinada ("multi") de vuelos.
 *
 * Ignav sólo acepta UN aeropuerto (IATA) y UNA fecha por request. Para ofrecer:
 *   - varios aeropuertos de ida y de vuelta (ej. EZE/AEP -> MIA/FLL),
 *   - flexibilidad de días independiente en ida y en vuelta,
 *   - y "más opciones en un solo request",
 * hacemos fan-out: generamos todas las combinaciones (orígenes × destinos ×
 * fechas de ida × fechas de vuelta), las disparamos en paralelo (Ignav no tiene
 * rate limit), y fusionamos todos los itinerarios en una sola lista ordenada por
 * precio. Cada combinación reutiliza el cache y el flights_client existente.
 *
 * Función pura respecto de la red: recibe el client por parámetro (testeable).
 */

import type { FlightSearcher } from "./cheapest";
import { shiftDate } from "./cheapest";
import { offerKey } from "./identity";
import { throwIfAborted } from "./searchContext";
import type { CabinClass, FlightResult, FlightSearchParams, SearchContext } from "./types";

export interface MultiSearchParams {
  origins: string[];
  destinations: string[];
  departureDate: string;
  returnDate?: string;
  /**
   * Fechas de ida explícitas (solo ida con ventana: una búsqueda por día). Si viene,
   * reemplaza a `departureDate` ± `flexOutDays`.
   */
  departureDates?: string[];
  /** ± días de flexibilidad en la ida (0 = fecha exacta). */
  flexOutDays: number;
  /** ± días de flexibilidad en la vuelta (0 = fecha exacta). Sólo round-trip. */
  flexReturnDays: number;
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap: number;
  cabinClass: CabinClass;
  maxStops?: number | null;
  maxPrice?: number | null;
  allowSelfTransfer?: boolean;
  market: string;
  currency: string;
}

export interface MultiSearchResult {
  /** Itinerarios fusionados de todas las combinaciones, ordenados por precio. */
  results: FlightResult[];
  /** Combinaciones planificadas (antes del tope). */
  combosPlanned: number;
  /** Combinaciones efectivamente buscadas (después del tope). */
  combosRun: number;
  /** Combinaciones que fallaron. */
  combosFailed: number;
  /** true si se recortó por el tope de combinaciones. */
  capped: boolean;
}

/** Tope de combinaciones por búsqueda (cada una es un request pago a Ignav). */
export const DEFAULT_COMBO_CAP = 60;

/**
 * Firma de itinerario para deduplicar basada en offerKey. Incluye el proveedor,
 * así que NUNCA se fusionan resultados de proveedores distintos (un mismo vuelo
 * puede aparecer en Ignav como reservable y en itamx como referencia: se conservan ambos).
 */
export function itinerarySignature(r: FlightResult): string {
  return offerKey(r);
}

/**
 * Offsets ordenados por cercanía a la fecha pedida: [0, -1, +1, -2, +2, ...].
 * Así, si hay que recortar por el tope, se conservan las fechas más cercanas.
 */
export function centeredOffsets(flex: number): number[] {
  const out = [0];
  for (let i = 1; i <= flex; i++) {
    out.push(-i, i);
  }
  return out;
}

/** Normaliza una lista de IATA: mayúsculas, sin duplicados, sin vacíos. */
function cleanCodes(codes: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of codes) {
    const code = c.trim().toUpperCase();
    if (code && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

/**
 * Genera todas las combinaciones de búsqueda atómicas (un aeropuerto y una
 * fecha por combinación), ordenadas por cercanía de fechas. Aplica el tope.
 */
export function buildSearchCombos(
  params: MultiSearchParams,
  cap = DEFAULT_COMBO_CAP,
): { combos: FlightSearchParams[]; planned: number; capped: boolean } {
  const origins = cleanCodes(params.origins);
  const destinations = cleanCodes(params.destinations);
  // Fechas de ida: las explícitas (en orden) o la pedida ± flex (las más cercanas primero).
  const outDates = params.departureDates?.length
    ? [...new Set(params.departureDates)]
    : centeredOffsets(params.flexOutDays).map((off) => shiftDate(params.departureDate, off));
  const retOffsets = params.returnDate ? centeredOffsets(params.flexReturnDays) : [0];

  const combos: FlightSearchParams[] = [];
  // Orden: fechas primero (para conservar las más cercanas al recortar), luego
  // aeropuertos.
  for (const outDate of outDates) {
    for (const retOff of retOffsets) {
      for (const origin of origins) {
        for (const destination of destinations) {
          if (origin === destination) continue;
          combos.push({
            origin,
            destination,
            departureDate: outDate,
            returnDate: params.returnDate
              ? shiftDate(params.returnDate, retOff)
              : undefined,
            adults: params.adults,
            children: params.children,
            infantsInSeat: params.infantsInSeat,
            infantsOnLap: params.infantsOnLap,
            cabinClass: params.cabinClass,
            maxStops: params.maxStops,
            maxPrice: params.maxPrice,
            allowSelfTransfer: params.allowSelfTransfer,
            market: params.market,
            currency: params.currency,
          });
        }
      }
    }
  }

  const planned = combos.length;
  const capped = planned > cap;
  return { combos: capped ? combos.slice(0, cap) : combos, planned, capped };
}

/**
 * Ejecuta la búsqueda combinada: dispara todas las combinaciones en paralelo,
 * fusiona los itinerarios, deduplica por ignavId (conservando el más barato) y
 * ordena por precio ascendente.
 */
export async function runMultiSearch(
  client: FlightSearcher,
  params: MultiSearchParams,
  cap = DEFAULT_COMBO_CAP,
  ctx?: SearchContext,
): Promise<MultiSearchResult> {
  const { combos, planned, capped } = buildSearchCombos(params, cap);

  const settled = await Promise.allSettled(combos.map((c) => client.search(c, ctx)));
  // Cancelado: no devolver un resultado parcial como si fuera completo.
  throwIfAborted(ctx?.signal);

  const byId = new Map<string, FlightResult>();
  let combosFailed = 0;
  settled.forEach((outcome) => {
    if (outcome.status === "rejected") {
      combosFailed++;
      return;
    }
    for (const r of outcome.value) {
      // Dedupe por firma de itinerario + proveedor (conserva el más barato).
      const key = itinerarySignature(r);
      const existing = byId.get(key);
      if (!existing || r.price < existing.price) byId.set(key, r);
    }
  });

  const results = [...byId.values()].sort((a, b) => a.price - b.price);

  return {
    results,
    combosPlanned: planned,
    combosRun: combos.length,
    combosFailed,
    capped,
  };
}
