/**
 * Referencia de mercado de un vuelo vendible: el precio que una fuente de
 * referencia (ITA Matrix, Google Flights) da para EL MISMO itinerario.
 *
 * Empareja por `flightItineraryKey` (aerolínea + número + aeropuertos + salida de
 * cada segmento; agnóstico de proveedor). Si varias fuentes lo traen, vale la más
 * barata. Puro: no busca nada, solo cruza lo que ya llegó.
 */

import { flightItineraryKey } from "./identity";
import type { FlightResult } from "./types";

export interface MarketReference {
  /** Precio de referencia en USD (total del grupo, como lo informa la fuente). */
  priceUsd: number;
  /** Fuente de referencia ("itamx", "gflights", …). */
  provider: string;
  /** Cuándo se obtuvo (ISO). */
  at?: string;
  /**
   * Diferencia del vendible contra la referencia (0.04 = el vendible está 4 % por
   * encima). null si el vendible no tiene valor en USD.
   */
  delta: number | null;
}

const usdOf = (f: FlightResult): number | null => {
  if (typeof f.priceUsd === "number" && f.priceUsd > 0) return f.priceUsd;
  return (f.currency || "").toUpperCase() === "USD" && f.price > 0 ? f.price : null;
};

/** Referencia de mercado por id de vuelo VENDIBLE (solo los que tienen par). */
export function marketReferences(flights: readonly FlightResult[]): Map<string, MarketReference> {
  const cheapestRef = new Map<string, { usd: number; f: FlightResult }>();
  for (const f of flights) {
    if (f.bookable) continue;
    const usd = usdOf(f);
    if (usd === null) continue;
    const key = flightItineraryKey(f);
    const prev = cheapestRef.get(key);
    if (!prev || usd < prev.usd) cheapestRef.set(key, { usd, f });
  }

  const out = new Map<string, MarketReference>();
  if (cheapestRef.size === 0) return out;
  for (const f of flights) {
    if (!f.bookable) continue;
    const ref = cheapestRef.get(flightItineraryKey(f));
    if (!ref) continue;
    const own = usdOf(f);
    out.set(f.id, {
      priceUsd: ref.usd,
      provider: ref.f.provider,
      at: ref.f.fetchedAt,
      delta: own === null ? null : (own - ref.usd) / ref.usd,
    });
  }
  return out;
}

/** "+4,2 %" / "−3 %" / "igual". */
export function deltaLabel(delta: number): string {
  const pct = Math.round(delta * 1000) / 10;
  if (pct === 0) return "igual";
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct).toLocaleString("es-AR", { maximumFractionDigits: 1 })} %`;
}
