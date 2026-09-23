/**
 * One-Way Combination (Fase F6) — armar la ida y la vuelta por separado.
 *
 * A veces dos one-way de aerolíneas distintas salen menos que el ida y vuelta. La
 * contra es que son DOS TICKETS: si se demora la ida, la aerolínea de la vuelta no
 * se hace cargo. Eso no es un detalle de letra chica, es lo primero que tiene que
 * ver el vendedor — por eso la estructura viaja con sus riesgos pegados.
 *
 * Tres barandas:
 *   - Solo combina tramos RESERVABLES y verificados. Una combinación con un tramo
 *     de referencia no es vendible (la arma igual, para mostrarla con su riesgo).
 *   - Solo propone la combinación si MEJORA al round-trip. Ahorro cero con el doble
 *     de riesgo no es una alternativa, es una peor opción.
 *   - Nunca se autoselecciona como mejor opción: eso lo decide el scoring con el
 *     criterio `risk`, y la presentación siempre muestra el RT al lado.
 */

import { buildTripStructure, type StructureLeg, type TripStructure } from "@/lib/flights/tripStructure";
import type { FlightResult } from "@/lib/flights/types";

/** Ahorro mínimo en USD para que valga la pena proponer dos tickets. */
export const MIN_SAVING_USD = 30;

export interface OneWayComboInput {
  /** El ida y vuelta de referencia (contra el que se compara). */
  roundTrip: FlightResult | null;
  /** Candidatos de solo ida. */
  outbounds: readonly FlightResult[];
  /** Candidatos de solo vuelta. */
  inbounds: readonly FlightResult[];
  /** Ids de ofertas ya verificadas (las demás entran como no vendibles). */
  verifiedIds?: ReadonlySet<string>;
  /** Ahorro mínimo para proponer la combinación. */
  minSavingUsd?: number;
}

/** Precio USD de una oferta, con los fallbacks del dominio. */
function usdOf(offer: FlightResult): number {
  return offer.provenance?.usd.amount ?? offer.priceUsd ?? offer.price;
}

/** El más barato de una lista. null si está vacía. */
function cheapest(offers: readonly FlightResult[]): FlightResult | null {
  let best: FlightResult | null = null;
  for (const o of offers) {
    if (!best || usdOf(o) < usdOf(best)) best = o;
  }
  return best;
}

/**
 * Arma la mejor combinación ida+vuelta y la compara contra el round-trip.
 * PURO: no toca la red, recibe los candidatos ya buscados.
 *
 * Devuelve `null` si no hay con qué combinar o si la combinación no ahorra lo
 * suficiente — en ese caso el round-trip se queda como única forma, que es lo
 * correcto: menos riesgo por el mismo precio.
 */
export function buildOneWayCombo(input: OneWayComboInput): TripStructure | null {
  const out = cheapest(input.outbounds);
  const back = cheapest(input.inbounds);
  if (!out || !back) return null;

  const referenceUsd = input.roundTrip ? usdOf(input.roundTrip) : null;
  const comboUsd = usdOf(out) + usdOf(back);
  const minSaving = input.minSavingUsd ?? MIN_SAVING_USD;

  // Sin ahorro real no se propone: el doble de riesgo tiene que comprar algo.
  if (referenceUsd !== null && referenceUsd - comboUsd < minSaving) return null;

  const verified = input.verifiedIds;
  const legs: StructureLeg[] = [
    {
      role: "outbound",
      offer: out,
      verified: verified ? verified.has(out.id) : Boolean(out.bookable),
      priceUsd: usdOf(out),
    },
    {
      role: "inbound",
      offer: back,
      verified: verified ? verified.has(back.id) : Boolean(back.bookable),
      priceUsd: usdOf(back),
    },
  ];

  return buildTripStructure("one-way-combo", legs, referenceUsd);
}

/**
 * Arma las estructuras a comparar: el round-trip de referencia y, si conviene, la
 * combinación. Siempre devuelve el RT primero — la combinación nunca se muestra
 * sola, va al lado de la forma que reemplazaría.
 */
export function buildComparableStructures(input: OneWayComboInput): TripStructure[] {
  const structures: TripStructure[] = [];

  if (input.roundTrip) {
    const rt = input.roundTrip;
    structures.push(
      buildTripStructure(
        "round-trip",
        [
          {
            role: "round-trip",
            offer: rt,
            verified: input.verifiedIds ? input.verifiedIds.has(rt.id) : Boolean(rt.bookable),
            priceUsd: usdOf(rt),
          },
        ],
        usdOf(rt),
      ),
    );
  }

  const combo = buildOneWayCombo(input);
  if (combo) structures.push(combo);

  return structures;
}
