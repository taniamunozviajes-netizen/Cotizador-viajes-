/**
 * Calidad de un itinerario como PENALIZACIÓN ADITIVA en USD (menor = mejor), usada
 * DENTRO de las grillas de descubrimiento para `bestValue`.
 *
 * NO confundir con `src/lib/scoring/` (motor de rankings 0..1 multi-criterio,
 * porcentual, del panel de recomendación). Son conceptos distintos: acá el "score"
 * es un precio-equivalente que penaliza mala calidad de vuelo para desempatar
 * celdas del calendario; allá es un ranking normalizado de opciones. Único puente:
 * `scoring/adapt.ts` reusa `flightQualityOf` de este módulo. (Antes este archivo se
 * llamaba `score.ts`; renombrado a `cellQuality.ts` en Fase 0 para deshacer la
 * ambigüedad de vocabulario — P1.3 de la auditoría. Los exports no cambiaron.)
 *
 * Las grillas de descubrimiento hoy resaltan solo el precio mínimo. Pero "el más
 * barato" puede ser un mal viaje (2 escalas, autoconexión, red-eye). Este módulo:
 *   1) extrae la SEÑAL DE VUELO de un itinerario (escalas, duración, overnight,
 *      autoconexión) — `flightQualityOf`;
 *   2) calcula un SCORE que penaliza esa mala calidad en unidades de precio, para
 *      poder resaltar también la "mejor relación precio/vuelo" — `scoreCell`.
 *
 * Todo PURO y testeable. Los pesos son configurables (contrato IA-ready: un futuro
 * selector-IA solo cambia estos números según el brief del cliente).
 */

import type { FlightLeg, FlightResult } from "./types";

/** Señal de vuelo de un itinerario (lo que la celda necesita para "mejores vuelos"). */
export interface FlightQuality {
  /** Escalas totales (ida + vuelta). */
  stops: number;
  /** Duración total puerta a puerta (min), o null si la fuente no la informa. */
  durationMinutes: number | null;
  /** Contiene algún tramo nocturno (red-eye / cruza medianoche) — el ícono luna de ITA. */
  overnight: boolean;
  /** Requiere autoconexión (el pasajero gestiona la conexión por su cuenta). */
  selfTransfer: boolean;
}

/** Pesos del score, en UNIDADES DE PRECIO (ej. cada escala "cuesta" w_stops). */
export interface ScoreWeights {
  /** Penalización por cada escala. */
  stop: number;
  /** Penalización por cada HORA de duración por encima de la más corta de la grilla. */
  hourOverMin: number;
  /** Penalización fija si requiere autoconexión. */
  selfTransfer: number;
  /** Penalización fija si tiene tramo nocturno. */
  overnight: number;
}

/**
 * Pesos por defecto (moderados, en USD aprox.). Elegidos para que la calidad
 * desempate sin dominar al precio: una escala ≈ US$40, una autoconexión ≈ US$60,
 * un red-eye ≈ US$25, y ≈ US$8 por hora de más respecto del vuelo más corto.
 */
export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  stop: 40,
  hourOverMin: 8,
  selfTransfer: 60,
  overnight: 25,
};

/** true si el tramo tiene un segmento que llega en un día posterior al de salida. */
export function isOvernight(leg: FlightLeg): boolean {
  for (const s of leg.segments) {
    const dep = (s.departsAt || "").slice(0, 10);
    const arr = (s.arrivesAt || "").slice(0, 10);
    if (dep && arr && arr > dep) return true;
  }
  return false;
}

/** Extrae la señal de vuelo de un itinerario (ida + vuelta). */
export function flightQualityOf(r: FlightResult): FlightQuality {
  const legs: FlightLeg[] = [r.outbound, r.inbound].filter((l): l is FlightLeg => Boolean(l));
  const stops = legs.reduce((a, l) => a + (l.stops ?? 0), 0);
  const durs = legs
    .map((l) => l.durationMinutes)
    .filter((x): x is number => typeof x === "number");
  const durationMinutes = durs.length ? durs.reduce((a, b) => a + b, 0) : null;
  const overnight = legs.some((l) => isOvernight(l));
  const selfTransfer = Boolean(r.requiresSelfTransfer);
  return { stops, durationMinutes, overnight, selfTransfer };
}

/**
 * Score de una celda (menor = mejor). Suma al precio las penalizaciones de calidad.
 * `minDuration` es la duración más corta de la grilla (referencia para el exceso);
 * si no se conoce, no penaliza duración. Una celda SIN señal de vuelo (calidad
 * ausente) puntúa igual a su precio (no inventa penalizaciones).
 */
export function scoreCell(
  price: number,
  quality: Partial<FlightQuality> | undefined,
  weights: ScoreWeights = DEFAULT_SCORE_WEIGHTS,
  minDuration?: number | null,
): number {
  if (!quality) return price;
  let penalty = 0;
  penalty += (quality.stops ?? 0) * weights.stop;
  if (
    typeof quality.durationMinutes === "number" &&
    typeof minDuration === "number" &&
    quality.durationMinutes > minDuration
  ) {
    penalty += ((quality.durationMinutes - minDuration) / 60) * weights.hourOverMin;
  }
  if (quality.selfTransfer) penalty += weights.selfTransfer;
  if (quality.overnight) penalty += weights.overnight;
  return price + penalty;
}
