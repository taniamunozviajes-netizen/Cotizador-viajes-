/**
 * Hidden-city (Fase F8b) — detección ESTRUCTURAL, detrás de flag.
 *
 * Skiplagged no expone hidden-city en su API (spike S2: 0 itinerarios en 4 rutas),
 * así que el plan va por el camino B: con los `segments` que ya traen todos los
 * providers, un one-way es hidden-city para el destino pedido si ese destino es una
 * ESCALA y no el final. Ej.: pedimos EZE→MAD y aparece EZE→MAD→FCO más barato.
 *
 * Barandas, no negociables:
 *   - Apagado por defecto (`SKIPLAGGING_ENABLED`). Con el flag apagado, nada cambia.
 *   - Solo solo-ida: con vuelta, al saltear un tramo la aerolínea cancela el resto.
 *   - NUNCA vendible: el ticket es a otra ciudad y viola las condiciones del carrier.
 *     Se muestra como dato, con su riesgo; no se cotiza ni se fusiona con normales.
 *   - Solo si mejora al directo por un margen: el riesgo tiene que comprar algo.
 */

import { buildTripStructure, type TripStructure } from "@/lib/flights/tripStructure";
import type { FlightResult } from "@/lib/flights/types";

/** Ahorro mínimo en USD contra la tarifa directa para mostrar un hidden-city. */
export const MIN_HIDDEN_SAVING_USD = 50;

export function hiddenCityEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.SKIPLAGGING_ENABLED === "true";
}

function usdOf(offer: FlightResult): number {
  return offer.provenance?.usd.amount ?? offer.priceUsd ?? offer.price;
}

/**
 * ¿El destino pedido es una escala intermedia de esta oferta? Solo solo-ida.
 * Devuelve el índice del segmento que llega al destino, o -1.
 */
export function hiddenStopIndex(offer: FlightResult, destination: string): number {
  if (offer.inbound) return -1;
  const segs = offer.outbound.segments;
  const dest = destination.toUpperCase();
  // Hasta el penúltimo: si llega al final, es un vuelo normal, no hidden-city.
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i].to.toUpperCase() === dest) return i;
  }
  return -1;
}

export interface HiddenCityInput {
  /** Destino que pidió el cliente (IATA). */
  destination: string;
  /** Candidatos solo-ida (típicamente búsquedas a destinos más allá). */
  candidates: readonly FlightResult[];
  /** Tarifa directa de referencia en USD. Sin ella no hay ahorro que medir. */
  directUsd: number | null;
  minSavingUsd?: number;
}

/**
 * Detecta las oportunidades hidden-city, las más baratas primero. PURO.
 * Sin tarifa directa devuelve [] — un "ahorro" sin referencia no significa nada.
 */
export function detectHiddenCity(input: HiddenCityInput): TripStructure[] {
  if (input.directUsd === null) return [];
  const minSaving = input.minSavingUsd ?? MIN_HIDDEN_SAVING_USD;

  return input.candidates
    .filter((o) => hiddenStopIndex(o, input.destination) >= 0)
    .filter((o) => input.directUsd! - usdOf(o) >= minSaving)
    .sort((a, b) => usdOf(a) - usdOf(b))
    .map((o) =>
      buildTripStructure(
        "hidden-city",
        // verified:false fuerza sellable:false y el riesgo "unverified-leg".
        [{ role: "outbound", offer: o, verified: false, priceUsd: usdOf(o) }],
        input.directUsd,
      ),
    );
}
