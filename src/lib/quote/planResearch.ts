/**
 * planResearch — intención → varias MOVIDAS de búsqueda, una por destino (Fase 1).
 *
 * El research a lo ancho es "buscar cada destino y comparar". Esto reusa `planSearch`
 * (misma regla de forma month/search, mismo cálculo de costo) aplicándolo a UN destino
 * por vez: parte `intent.route.destinations` en movidas individuales. PURO y
 * DETERMINISTA: la FORMA y el COSTO los decide la regla, no la IA.
 *
 * Acota la amplitud a `maxDestinations` (guarda de Fase 1: la ruta es síncrona y no
 * debe colgar). La profundidad (probar estrategias) llega en Fase 2 con streaming.
 */

import { planSearch, type AgencyDefaults, type SearchPlan } from "./planSearch";
import type { QuoteIntent } from "./session";

/** Una movida del research: una búsqueda planificada para un destino concreto. */
export interface ResearchMove {
  /** Destino de esta movida (IATA tal como se buscará). */
  destination: string;
  /** Plan de búsqueda para ESE destino (destinations = [destination]). */
  plan: SearchPlan;
  /** Llamadas estimadas al proveedor reservable (espeja `plan.estimatedCost`). */
  estimatedCalls: number;
}

export interface ResearchPlan {
  moves: ResearchMove[];
  /** Destinos que trae la intención (antes de capear). */
  destinationsRequested: number;
  /** true si se recortó a `maxDestinations`. */
  cappedDestinations: boolean;
  /** false si falta ruta o fecha (no se puede disparar sin completar). */
  executable: boolean;
  /** Qué falta para ejecutar (ruta/fecha), para el confirm de la UI. */
  missing: string[];
}

export interface PlanResearchOptions {
  /** Tope de destinos a explorar (guarda de Fase 1). Default 3. */
  maxDestinations?: number;
}

/**
 * Planifica el research. Determinista. Emite una movida por destino (capeado), cada
 * una con su plan de `planSearch`. Si no hay ruta/fecha, `executable=false` y `missing`
 * dice qué completar (igual que `planSearch`).
 */
export function planResearch(
  intent: QuoteIntent,
  agency: AgencyDefaults,
  opts: PlanResearchOptions = {},
): ResearchPlan {
  const maxDestinations = Math.max(1, opts.maxDestinations ?? 3);
  const origins = intent.route?.origins ?? [];
  const allDestinations = intent.route?.destinations ?? [];

  // Missing global (ruta = origen Y destino; fecha) — mismo criterio que planSearch.
  const missing: string[] = [];
  if (origins.length === 0 || allDestinations.length === 0) missing.push("ruta");
  if (!intent.dateWindow?.start) missing.push("fecha");
  const executable = missing.length === 0;

  const cappedDestinations = allDestinations.length > maxDestinations;
  const destinations = allDestinations.slice(0, maxDestinations);

  const moves: ResearchMove[] = destinations.map((destination) => {
    // Sub-intención con UN solo destino: reusa la regla de forma + costo de planSearch.
    const subIntent: QuoteIntent = {
      ...intent,
      route: { origins, destinations: [destination] },
    };
    const plan = planSearch(subIntent, agency);
    return { destination, plan, estimatedCalls: plan.estimatedCost.ignavCalls };
  });

  return {
    moves,
    destinationsRequested: allDestinations.length,
    cappedDestinations,
    executable,
    missing,
  };
}

/** Suma de llamadas estimadas de todas las movidas (para el confirm de costo). */
export function totalEstimatedCalls(plan: ResearchPlan): number {
  return plan.moves.reduce((acc, m) => acc + m.estimatedCalls, 0);
}
