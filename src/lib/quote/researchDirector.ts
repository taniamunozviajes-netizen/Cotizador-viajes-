/**
 * researchDirector — el "cerebro" del bot de research (Fase 2). PURO.
 *
 * NO es un agente LLM: es un motor de REGLAS determinista. Dado un objetivo (intent),
 * un perfil y un presupuesto, corre un LADDER de estrategias ordenado por valor
 * esperado, alimentando el MISMO pool de Fase 1 (`buildResearchPool`) y emitiendo un
 * `ResearchStep` por movida (para la UI en vivo estilo Cowork). Para reservar tarifas
 * reproducibles, la red entra INYECTADA (`deps.runMove`); acá no se toca fetch.
 *
 * Ladder (por valor esperado):
 *   1. baseline — todos los proveedores × ventana×noches, por destino.
 *   2. pos-sweep — mismo pedido con otro punto de venta (US) [pendiente spike: off por defecto].
 *   3. widen-dates — amplía ventana y rango de noches.
 *   4. alt-airports — orígenes vecinos (EZE↔AEP, ...).
 *   5. relax-filters — afloja filtros BLANDOS (nocturno/autoconexión/escala larga),
 *      respetando los límites DUROS del cliente (presupuesto, maxStops).
 *
 * Parada: MESETA (K movidas sin mejorar el mejor por destino) o PRESUPUESTO
 * (llamadas/tiempo). El "mejor" sale del engine, nunca de una opinión.
 */

import { AIRPORT_CITY, buildResearchPool, type PooledItinerary, type ResearchPoolResult } from "./researchPool";
import type { QuoteIntent } from "./session";
import type { PreferenceProfile } from "@/lib/scoring/types";
import { ResearchBudget, type BudgetSnapshot } from "./researchBudget";

export type ResearchLever = "baseline" | "pos-sweep" | "widen-dates" | "alt-airports" | "relax-filters";

/** Una movida del ladder: un sub-pedido (un destino) con overrides de la palanca. */
export interface DirectorMove {
  lever: ResearchLever;
  /** Destino buscado (IATA). */
  destination: string;
  /** Sub-intención de UN destino, con los overrides de la palanca aplicados. */
  intent: QuoteIntent;
  /** Punto de venta de la movida (la palanca pos-sweep lo cambia). */
  market: string;
  /** Llamadas estimadas al proveedor reservable (para el presupuesto). */
  estimatedCalls: number;
  /** Clave de presupuesto (hoy "ignav"). */
  providerKey: string;
  /** Qué intenta esta movida (para la traza/UI). */
  note: string;
}

/** Un paso emitido por el director (tarjeta de "uso de herramienta" en la UI). */
export interface ResearchStep {
  index: number;
  lever: ResearchLever;
  destination: string;
  note: string;
  status: "ran" | "skipped";
  reason?: string;
  /** Itinerarios confirmados NUEVOS que aportó la movida (delta del pool). */
  found: number;
  /** Mejor precio USD por destino DESPUÉS de la movida (foto del objetivo). */
  bestUsdByDestination: Record<string, number>;
  budget: BudgetSnapshot;
}

export interface DirectorOptions {
  maxDestinations?: number;
  /** Punto de venta base de la agencia (default "US"). */
  agencyMarket?: string;
  /** Movidas seguidas sin mejorar antes de cortar por meseta (default 2). */
  plateauPatience?: number;
  /** Habilita la palanca pos-sweep (pendiente de spike de override de market). */
  posSweepEnabled?: boolean;
  /** Punto de venta alternativo para pos-sweep (ej. "US"). */
  posMarket?: string;
  /** Vecinos por aeropuerto de origen (para alt-airports). Default derivado de metros. */
  neighbors?: Record<string, string[]>;
  /**
   * Cerebro HÍBRIDO (Fase 3): reordena/poda el ladder. Recibe las movidas deterministas
   * y devuelve la lista a correr (subconjunto/orden) + por qué. La IA SOLO elige orden,
   * nunca fija precios. Si falla, el director usa el orden original.
   */
  rankMoves?: (moves: DirectorMove[]) => Promise<{ moves: DirectorMove[]; rationale?: string; source?: string }>;
}

export interface DirectorDeps {
  /** Ejecuta una movida y devuelve itinerarios (la red se inyecta acá). */
  runMove: (move: DirectorMove) => Promise<PooledItinerary[]>;
  /** Se llama con cada paso (para streaming/UI). Opcional. */
  onStep?: (step: ResearchStep) => void;
  /** Se llama una vez con el plan del cerebro híbrido (antes de correr). Opcional. */
  onPlan?: (plan: DirectorPlan) => void;
}

/** Decisión del cerebro híbrido sobre el ladder (para la UI). */
export interface DirectorPlan {
  rationale: string;
  source: string;
  /** Cuántas movidas quedaron tras el reordenamiento/poda. */
  count: number;
}

export interface DirectorResult {
  pool: ResearchPoolResult;
  steps: ResearchStep[];
  stoppedBy: "ladder-exhausted" | "plateau" | "budget";
  /** Presente si actuó el cerebro híbrido. */
  plan?: DirectorPlan;
}

/** Vecinos por defecto: reverso del mapa de metros (EZE↔AEP, JFK↔EWR↔LGA, ...). */
export function defaultNeighbors(): Record<string, string[]> {
  const byCity = new Map<string, string[]>();
  for (const [iata, city] of Object.entries(AIRPORT_CITY)) {
    const arr = byCity.get(city) ?? [];
    arr.push(iata);
    byCity.set(city, arr);
  }
  const out: Record<string, string[]> = {};
  for (const airports of byCity.values()) {
    for (const a of airports) out[a] = airports.filter((x) => x !== a);
  }
  return out;
}

/** Sub-intención de un solo destino a partir del objetivo global. */
function subIntent(intent: QuoteIntent, origins: string[], destination: string, extra?: Partial<QuoteIntent>): QuoteIntent {
  return {
    route: { origins, destinations: [destination] },
    dateWindow: intent.dateWindow,
    nightsRange: intent.nightsRange,
    passengers: intent.passengers,
    preferences: intent.preferences,
    ...extra,
  };
}

/** Construción del ladder de movidas (determinista). Lever-major: baseline de todos
 *  los destinos primero, luego la palanca siguiente. */
export function buildLadder(
  intent: QuoteIntent,
  agencyMarket: string,
  opts: DirectorOptions = {},
): DirectorMove[] {
  const maxDestinations = Math.max(1, opts.maxDestinations ?? 3);
  const origins = intent.route?.origins ?? [];
  const destinations = (intent.route?.destinations ?? []).slice(0, maxDestinations);
  const neighbors = opts.neighbors ?? defaultNeighbors();
  const calls = 8; // MONTH_TOP_K por movida (estimación de verificación reservable)
  const moves: DirectorMove[] = [];
  if (origins.length === 0 || destinations.length === 0 || !intent.dateWindow?.start) return moves;

  const base = (lever: ResearchLever, destination: string, ovIntent: QuoteIntent, market: string, note: string): DirectorMove => ({
    lever, destination, intent: ovIntent, market, estimatedCalls: calls, providerKey: "ignav", note,
  });

  // 1) baseline
  for (const d of destinations) {
    moves.push(base("baseline", d, subIntent(intent, origins, d), agencyMarket, `Baseline ${d}: todos los proveedores, ventana×noches`));
  }

  // 2) pos-sweep (pendiente de spike; off por defecto)
  if (opts.posSweepEnabled && opts.posMarket && opts.posMarket !== agencyMarket) {
    for (const d of destinations) {
      moves.push(base("pos-sweep", d, subIntent(intent, origins, d), opts.posMarket, `POS ${opts.posMarket} ${d}: otro punto de venta`));
    }
  }

  // 3) widen-dates
  const dw = intent.dateWindow;
  const nr = intent.nightsRange;
  if (dw && nr) {
    const widened: Partial<QuoteIntent> = {
      dateWindow: { start: dw.start, windowDays: Math.min(60, (dw.windowDays ?? 30) + 14) },
      nightsRange: { min: Math.max(1, nr.min - 1), max: nr.max + 2 },
    };
    for (const d of destinations) {
      moves.push(base("widen-dates", d, subIntent(intent, origins, d, widened), agencyMarket, `Ampliar fechas ${d}: +14 días ventana, noches ${widened.nightsRange!.min}-${widened.nightsRange!.max}`));
    }
  }

  // 4) alt-airports (orígenes vecinos)
  const altOrigins = Array.from(new Set(origins.flatMap((o) => neighbors[o.toUpperCase()] ?? [])));
  if (altOrigins.length) {
    const combined = Array.from(new Set([...origins.map((o) => o.toUpperCase()), ...altOrigins]));
    for (const d of destinations) {
      moves.push(base("alt-airports", d, subIntent(intent, combined, d), agencyMarket, `Aeropuertos alternativos ${d}: ${altOrigins.join("/")}`));
    }
  }

  // 5) relax-filters (aflojar BLANDOS, mantener duros: presupuesto, maxStops)
  const k = intent.preferences?.constraints;
  const hasSoft = k && (k.noOvernight || k.noSelfTransfer || typeof k.maxLayoverHours === "number");
  if (intent.preferences && hasSoft) {
    const relaxed: PreferenceProfile = {
      weights: intent.preferences.weights,
      constraints: {
        budgetUsdMax: k?.budgetUsdMax ?? null,
        maxStops: k?.maxStops ?? null,
        // blandos removidos
      },
    };
    for (const d of destinations) {
      moves.push(base("relax-filters", d, subIntent(intent, origins, d, { preferences: relaxed }), agencyMarket, `Aflojar filtros blandos ${d} (mantiene presupuesto/escalas)`));
    }
  }

  return moves;
}

/** Foto del objetivo: mejor precio USD por destino (de los campeones del pool). */
function objectiveOf(pool: ResearchPoolResult): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of pool.champions) out[c.destination] = c.scored.candidate.priceUsd;
  return out;
}

/** ¿La movida MEJORÓ el objetivo? Nuevo destino con campeón, o un destino más barato. */
function improved(prev: Record<string, number>, cur: Record<string, number>): boolean {
  for (const [dest, usd] of Object.entries(cur)) {
    const before = prev[dest];
    if (before === undefined || usd < before) return true;
  }
  return false;
}

/**
 * Corre el ladder contra el presupuesto, alimentando un pool común y emitiendo pasos.
 * Determinista dado `deps.runMove`. Para por meseta (K sin mejorar) o presupuesto.
 */
export async function runResearchDirector(
  intent: QuoteIntent,
  profile: PreferenceProfile,
  budget: ResearchBudget,
  deps: DirectorDeps,
  opts: DirectorOptions = {},
): Promise<DirectorResult> {
  const patience = Math.max(1, opts.plateauPatience ?? 2);
  const baseMoves = buildLadder(intent, opts.agencyMarket ?? "US", opts);

  // Cerebro híbrido (Fase 3): la IA reordena/poda el ladder. Fallback = orden original.
  let moves = baseMoves;
  let plan: DirectorPlan | undefined;
  if (opts.rankMoves && baseMoves.length > 0) {
    try {
      const ranked = await opts.rankMoves(baseMoves);
      if (ranked.moves.length > 0) moves = ranked.moves;
      plan = { rationale: ranked.rationale ?? "", source: ranked.source ?? "ai", count: moves.length };
    } catch {
      plan = { rationale: "La IA no pudo reordenar; se usa el orden determinista.", source: "fallback", count: moves.length };
    }
    deps.onPlan?.(plan);
  }

  const inputs: PooledItinerary[] = [];
  const steps: ResearchStep[] = [];
  let pool = buildResearchPool(inputs, profile);
  let prevObjective: Record<string, number> = {};
  let noImprove = 0;
  let stoppedBy: DirectorResult["stoppedBy"] = "ladder-exhausted";
  let index = 0;

  for (const move of moves) {
    // Guarda de presupuesto (llamadas + tiempo).
    if (!budget.canAfford(move.providerKey, move.estimatedCalls)) {
      const expired = budget.expired();
      steps.push({
        index: index++,
        lever: move.lever,
        destination: move.destination,
        note: move.note,
        status: "skipped",
        reason: expired ? "tiempo de research agotado" : "presupuesto de llamadas agotado",
        found: 0,
        bestUsdByDestination: objectiveOf(pool),
        budget: budget.snapshot(),
      });
      deps.onStep?.(steps[steps.length - 1]);
      if (expired) {
        stoppedBy = "budget";
        break;
      }
      continue;
    }

    const before = pool.pool.length;
    const got = await deps.runMove(move);
    budget.spend(move.providerKey, move.estimatedCalls);
    // Etiqueta el destino de cada itinerario con el de la movida (por si el executor no lo hizo).
    for (const it of got) inputs.push({ ...it, destination: it.destination || move.destination });
    pool = buildResearchPool(inputs, profile);
    const found = pool.pool.length - before;
    const objective = objectiveOf(pool);

    const step: ResearchStep = {
      index: index++,
      lever: move.lever,
      destination: move.destination,
      note: move.note,
      status: "ran",
      found,
      bestUsdByDestination: objective,
      budget: budget.snapshot(),
    };
    steps.push(step);
    deps.onStep?.(step);

    if (improved(prevObjective, objective)) {
      noImprove = 0;
      prevObjective = objective;
    } else {
      noImprove++;
      if (noImprove >= patience) {
        stoppedBy = "plateau";
        break;
      }
    }
  }

  return { pool, steps, stoppedBy, plan };
}
