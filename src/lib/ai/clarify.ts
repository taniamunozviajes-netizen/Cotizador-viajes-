/**
 * clarify — UNA repregunta corta antes de gastar en una búsqueda paga (Fase 2).
 *
 * Antes de disparar Ignav con info ambigua/faltante, conviene preguntar UNA cosa (la
 * más importante) en vez de quemar una búsqueda desperdiciada. Es DETERMINISTA (no
 * necesita LLM): mira la intención y devuelve la pregunta de mayor valor, o null si
 * ya está lista para buscar. Barato y predecible.
 *
 * Prioridad: fecha > origen > presupuesto (si compara varios destinos) > prioridad
 * (precio vs. directo, si no hay señal de preferencia). Una sola por vez.
 */

import type { QuoteIntent } from "@/lib/quote/session";

export type ClarifyField = "date" | "origin" | "budget" | "priority";

export interface Clarification {
  field: ClarifyField;
  question: string;
}

/** ¿La intención trae alguna señal de prioridad (pesos no triviales o restricciones)? */
function hasPrioritySignal(intent: QuoteIntent): boolean {
  const prefs = intent.preferences;
  if (!prefs) return false;
  const c = prefs.constraints;
  if (c && (c.budgetUsdMax != null || c.noSelfTransfer || c.noOvernight || c.maxLayoverHours != null)) {
    return true;
  }
  // Pesos: si price domina claramente (o algún criterio se destaca), hay señal.
  const w = prefs.weights as Record<string, number> | undefined;
  if (w) {
    const vals = Object.values(w).filter((n) => typeof n === "number");
    if (vals.length) {
      const max = Math.max(...vals);
      const total = vals.reduce((a, b) => a + b, 0) || 1;
      if (max / total >= 0.45) return true; // un criterio pesa ≥45% → hay prioridad
    }
  }
  return false;
}

/**
 * Devuelve la repregunta más importante para esta intención, o null si no hace falta.
 * Determinista y de una sola pregunta.
 */
export function nextClarification(intent: QuoteIntent): Clarification | null {
  const destinations = intent.route?.destinations ?? [];
  const origins = intent.route?.origins ?? [];

  if (!intent.dateWindow?.start) {
    return { field: "date", question: "¿Tenés una fecha aproximada de salida? (aunque sea el mes)" };
  }
  if (origins.length === 0) {
    return { field: "origin", question: "¿Desde qué ciudad o aeropuerto salen?" };
  }
  if (destinations.length >= 2 && (intent.preferences?.constraints?.budgetUsdMax ?? null) == null) {
    return {
      field: "budget",
      question: "¿Hay un presupuesto tope por persona en USD? Ayuda a comparar destinos.",
    };
  }
  if (!hasPrioritySignal(intent)) {
    return {
      field: "priority",
      question: "¿Qué prioriza el cliente: precio más bajo o vuelo más directo?",
    };
  }
  return null;
}
