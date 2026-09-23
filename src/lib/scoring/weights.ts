/**
 * Perfiles de pesos por defecto (Fase F1). Son DATOS, no código: se pueden cambiar
 * sin tocar el motor (la agencia los override­a por config/panel o por búsqueda, y
 * la IA puede proponerlos desde el brief del cliente).
 *
 * Los rankings nombrados usan un perfil fijo cada uno; "Best Overall" usa el perfil
 * ACTIVO (el del cliente, o el balanceado por defecto).
 */

import type { Weights } from "./types";

/**
 * Balanceado, LIDERADO POR PRECIO (default de agencia). Es el ejemplo de la sesión:
 * el objetivo del cotizador sigue siendo encontrar oportunidades económicas.
 */
export const DEFAULT_WEIGHTS: Weights = {
  price: 44,
  duration: 14,
  stops: 14,
  schedule: 9,
  hotel: 9,
  risk: 10,
};

/** Perfil "Best Value": precio pesado, pero la calidad desempata más que en el default. */
export const VALUE_WEIGHTS: Weights = {
  price: 40,
  duration: 18,
  stops: 18,
  schedule: 14,
  hotel: 0,
  risk: 10,
};

/** Perfil "Best Schedule": prioriza duración, escalas y horarios sobre el precio. */
export const SCHEDULE_WEIGHTS: Weights = {
  price: 18,
  duration: 27,
  stops: 27,
  schedule: 18,
  hotel: 0,
  risk: 10,
};

/** Perfil "Best Duration" (el más rápido): manda el tiempo de vuelo, el precio desempata. */
export const FASTEST_WEIGHTS: Weights = {
  price: 9,
  duration: 43,
  stops: 29,
  schedule: 14,
  hotel: 0,
  risk: 5,
};

/** Cap de sobreprecio por defecto para marcar "premium" (decisión de la sesión: +25%). */
export const DEFAULT_PREMIUM_UPLIFT = 0.25;

/**
 * Resuelve los pesos activos: default ← override (parcial). Solo toma valores
 * numéricos válidos (>= 0) del override; el resto queda en el default. Los pesos
 * son DATOS: cambiarlos no toca el motor.
 */
export function resolveWeights(override?: Partial<Record<keyof Weights, number>>): Weights {
  const out: Weights = { ...DEFAULT_WEIGHTS };
  if (override) {
    for (const k of Object.keys(DEFAULT_WEIGHTS) as (keyof Weights)[]) {
      const v = override[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
    }
  }
  return out;
}
