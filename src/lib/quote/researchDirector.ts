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
  /** Fase 3: por qué la IA eligió esta palanca (narrativa, sin números). */
  rationale?: string;
}

/** Resumen SIN precios de una palanca ya corrida (para que la IA elija la próxima). */
export interface LeverOutcome {
  lever: ResearchLever;
  note: string;
  /** Itinerarios confirmados que aportó (conteo, no precios). */
  foundConfirmed: number;
  /** ¿Mejoró el objetivo (nuevo destino con campeón o alguno más barato)? */
  improved: boolean;
}

/** Contexto que ve la IA para elegir la próxima palanca (Fase 3). SIN precios. */
export interface NextMoveContext {
  destinations: string[];
  /** Palancas todavía no corridas (entre las que la IA DEBE elegir). */
  availableLevers: ResearchLever[];
  /** Qué se corrió y con qué resultado (conteos + mejora, nunca precios). */
  history: LeverOutcome[];
  /** Presupuesto restante como fracción [0..1] (llamadas y tiempo). */
  budget: { callsLeftFrac: number; timeLeftFrac: number };
}

/** Decisión de la IA: la próxima palanca (de `availableLevers`) o "stop". */
export interface NextMoveDecision {
  lever: ResearchLever | "stop";
  rationale?: string;
  source?: string;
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
  /**
   * Orquestación ADAPTATIVA (Fase 3): tras cada palanca, la IA elige la SIGUIENTE
   * entre las que quedan (o "stop"), mirando un resumen SIN precios. Barandas duras:
   * solo elige palancas predefinidas (nunca inventa); el `ResearchBudget` sigue
   * cortando; el precio/ranking siguen 100% deterministas. Si falla o elige algo
   * inválido, el director sigue con la próxima palanca del orden determinista.
   * Tiene prioridad sobre `rankMoves` si ambos se pasan.
   */
  chooseNext?: (ctx: NextMoveContext) => Promise<NextMoveDecision>;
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

/**
 * Métrica de VALOR del research (Fase 3): permite comparar la ruta dirigida por IA
 * contra la escalera determinista. `directedMovesToBest` vs `deterministicMovesToBest`
 * miden, sobre EL MISMO conjunto de movidas corridas, en cuántas movidas cada ORDEN
 * llegó a la mejor tarifa final — así se ve si el orden de la IA fue más eficiente.
 * Se registra por research (persistida) para evaluar si conviene promover la IA a
 * default; sin esta medición, la orquestación IA NO es el default.
 */
export interface DirectorMetric {
  directed: boolean;
  leversRun: ResearchLever[];
  movesRun: number;
  callsSpent: number;
  elapsedMs: number;
  /** Suma de la mejor tarifa USD por destino (objetivo final). null si no hubo campeón. */
  bestUsdTotal: number | null;
  /** Movidas hasta alcanzar la mejor tarifa, en el ORDEN que se corrió. */
  directedMovesToBest: number;
  /** Movidas hasta la misma tarifa si se corriera en el ORDEN determinista (mismo set). */
  deterministicMovesToBest: number;
  stoppedBy: "ladder-exhausted" | "plateau" | "budget";
}

export interface DirectorResult {
  pool: ResearchPoolResult;
  steps: ResearchStep[];
  stoppedBy: "ladder-exhausted" | "plateau" | "budget";
  /** Presente si actuó el cerebro híbrido. */
  plan?: DirectorPlan;
  /** Métrica de valor (siempre presente). */
  metric: DirectorMetric;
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

/** Palancas en orden de ladder (únicas, preservando el orden de `buildLadder`). */
function leversInOrder(moves: DirectorMove[]): ResearchLever[] {
  const seen = new Set<ResearchLever>();
  const out: ResearchLever[] = [];
  for (const m of moves) {
    if (!seen.has(m.lever)) {
      seen.add(m.lever);
      out.push(m.lever);
    }
  }
  return out;
}

/** Suma de la mejor tarifa USD por destino (objetivo global). null si no hay campeón. */
function bestUsdTotalOf(pool: ResearchPoolResult): number | null {
  if (pool.champions.length === 0) return null;
  return pool.champions.reduce((sum, c) => sum + c.scored.candidate.priceUsd, 0);
}

/** ¿El pool ya alcanzó, para CADA destino del objetivo final, su mejor tarifa? */
function reachedObjective(pool: ResearchPoolResult, finalObjective: Record<string, number>): boolean {
  const cur = objectiveOf(pool);
  for (const [dest, price] of Object.entries(finalObjective)) {
    if (cur[dest] === undefined || cur[dest] > price) return false;
  }
  return true;
}

/**
 * ¿En cuántas movidas (acumulando `contributions` EN ESTE ORDEN) se alcanza por
 * primera vez el objetivo final (la mejor tarifa de CADA destino)? PURO. Reconstruye
 * el pool por prefijo. Mide eficiencia de ORDEN sobre el mismo conjunto de movidas.
 * Usa completitud por destino (no una suma: sumar destinos nuevos no es monótono).
 */
function movesToReachTarget(
  contributions: Array<{ itineraries: PooledItinerary[] }>,
  profile: PreferenceProfile,
  finalObjective: Record<string, number>,
): number {
  if (Object.keys(finalObjective).length === 0) return 0;
  const inputs: PooledItinerary[] = [];
  for (let i = 0; i < contributions.length; i++) {
    inputs.push(...contributions[i].itineraries);
    if (reachedObjective(buildResearchPool(inputs, profile), finalObjective)) return i + 1;
  }
  return contributions.length;
}

/**
 * Corre el ladder contra el presupuesto, alimentando un pool común y emitiendo pasos.
 * Determinista dado `deps.runMove`. Para por meseta (K sin mejorar) o presupuesto.
 *
 * Modos:
 *   - Fijo (default): corre las movidas en orden de ladder (o el orden de `rankMoves`).
 *   - Adaptativo (Fase 3, `opts.chooseNext`): tras cada palanca, la IA elige la próxima
 *     entre las que quedan mirando un resumen SIN precios. Barandas: solo palancas
 *     predefinidas; el presupuesto sigue cortando; el ranking es determinista.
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
  const destinations = (intent.route?.destinations ?? []).slice(0, Math.max(1, opts.maxDestinations ?? 3));

  const inputs: PooledItinerary[] = [];
  const steps: ResearchStep[] = [];
  const contributions: Array<{ move: DirectorMove; itineraries: PooledItinerary[] }> = [];
  let pool = buildResearchPool(inputs, profile);
  let prevObjective: Record<string, number> = {};
  let noImprove = 0;
  let stoppedBy: DirectorResult["stoppedBy"] = "ladder-exhausted";
  let index = 0;

  /** Corre UNA movida (con guarda de presupuesto). Devuelve el desenlace para el loop. */
  async function execMove(
    move: DirectorMove,
    rationale?: string,
  ): Promise<"ran" | "skipped" | "stop-budget" | "stop-plateau"> {
    if (!budget.canAfford(move.providerKey, move.estimatedCalls)) {
      const expired = budget.expired();
      const step: ResearchStep = {
        index: index++,
        lever: move.lever,
        destination: move.destination,
        note: move.note,
        status: "skipped",
        reason: expired ? "tiempo de research agotado" : "presupuesto de llamadas agotado",
        found: 0,
        bestUsdByDestination: objectiveOf(pool),
        budget: budget.snapshot(),
        rationale,
      };
      steps.push(step);
      deps.onStep?.(step);
      return expired ? "stop-budget" : "skipped";
    }

    const before = pool.pool.length;
    const got = await deps.runMove(move);
    budget.spend(move.providerKey, move.estimatedCalls);
    const norm = got.map((it) => ({ ...it, destination: it.destination || move.destination }));
    inputs.push(...norm);
    contributions.push({ move, itineraries: norm });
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
      rationale,
    };
    steps.push(step);
    deps.onStep?.(step);

    if (improved(prevObjective, objective)) {
      noImprove = 0;
      prevObjective = objective;
      return "ran";
    }
    noImprove++;
    return noImprove >= patience ? "stop-plateau" : "ran";
  }

  let plan: DirectorPlan | undefined;
  let directed = false;

  if (opts.chooseNext && baseMoves.length > 0) {
    // === Modo ADAPTATIVO (Fase 3): la IA elige la próxima palanca ===
    directed = true;
    const allLevers = leversInOrder(baseMoves);
    const movesByLever = new Map<ResearchLever, DirectorMove[]>();
    for (const m of baseMoves) {
      const arr = movesByLever.get(m.lever) ?? [];
      arr.push(m);
      movesByLever.set(m.lever, arr);
    }
    const run = new Set<ResearchLever>();
    const history: LeverOutcome[] = [];
    let lastRationale = "";
    let lastSource = "ai";

    // Corre una palanca entera (todas sus movidas por destino) y registra el outcome.
    const runLever = async (lever: ResearchLever, rationale?: string): Promise<"ok" | "stop"> => {
      run.add(lever);
      const before = objectiveOf(pool);
      const foundBefore = pool.pool.length;
      for (const move of movesByLever.get(lever) ?? []) {
        const r = await execMove(move, rationale);
        if (r === "stop-budget") {
          stoppedBy = "budget";
          history.push({ lever, note: move.note, foundConfirmed: pool.pool.length - foundBefore, improved: improved(before, objectiveOf(pool)) });
          return "stop";
        }
        if (r === "stop-plateau") {
          stoppedBy = "plateau";
          history.push({ lever, note: move.note, foundConfirmed: pool.pool.length - foundBefore, improved: improved(before, objectiveOf(pool)) });
          return "stop";
        }
      }
      history.push({
        lever,
        note: movesByLever.get(lever)?.[0]?.note ?? lever,
        foundConfirmed: pool.pool.length - foundBefore,
        improved: improved(before, objectiveOf(pool)),
      });
      return "ok";
    };

    // Semilla determinista: baseline SIEMPRE primero (poblar el pool).
    if (allLevers.includes("baseline")) {
      if ((await runLever("baseline")) === "stop") {
        // baseline cortó por presupuesto/meseta
      }
    }

    // Loop: la IA elige la próxima palanca entre las que quedan.
    while (stoppedBy === "ladder-exhausted") {
      const available = allLevers.filter((l) => !run.has(l));
      if (available.length === 0) break;
      let decision: NextMoveDecision;
      try {
        decision = await opts.chooseNext({
          destinations,
          availableLevers: available,
          history: [...history],
          budget: { callsLeftFrac: budget.callsLeftFrac("ignav"), timeLeftFrac: budget.timeLeftFrac() },
        });
      } catch {
        decision = { lever: available[0], rationale: "La IA no respondió; sigo con el orden determinista.", source: "fallback" };
      }
      // Baranda: la palanca DEBE estar entre las disponibles; si no, o "stop", o inválida
      // → cae al orden determinista (primera disponible) salvo que pida parar explícito.
      if (decision.lever === "stop") {
        lastRationale = decision.rationale ?? "La IA decidió no seguir explorando.";
        lastSource = decision.source ?? "ai";
        break;
      }
      const chosen = available.includes(decision.lever as ResearchLever)
        ? (decision.lever as ResearchLever)
        : available[0];
      lastRationale = decision.rationale ?? "";
      lastSource = decision.source ?? "ai";
      if ((await runLever(chosen, decision.rationale)) === "stop") break;
    }

    plan = {
      rationale: lastRationale || "La IA dirigió la exploración eligiendo las palancas por resultado.",
      source: lastSource,
      count: steps.filter((s) => s.status === "ran").length,
    };
    deps.onPlan?.(plan);
  } else {
    // === Modo FIJO (default): orden de ladder, con `rankMoves` opcional (parkeado) ===
    let moves = baseMoves;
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

    for (const move of moves) {
      const r = await execMove(move);
      if (r === "stop-budget") {
        stoppedBy = "budget";
        break;
      }
      if (r === "stop-plateau") {
        stoppedBy = "plateau";
        break;
      }
    }
  }

  // === Métrica de valor (Fase 3): eficiencia del orden corrido vs. el determinista ===
  const finalObjective = objectiveOf(pool);
  const ladderIdx = new Map<DirectorMove, number>();
  baseMoves.forEach((m, i) => ladderIdx.set(m, i));
  const deterministicOrder = [...contributions].sort(
    (a, b) => (ladderIdx.get(a.move) ?? 0) - (ladderIdx.get(b.move) ?? 0),
  );
  const metric: DirectorMetric = {
    directed,
    leversRun: leversInOrder(contributions.map((c) => c.move)),
    movesRun: contributions.length,
    callsSpent: budget.snapshot().callsByProvider.ignav ?? 0,
    elapsedMs: budget.snapshot().elapsedMs,
    bestUsdTotal: bestUsdTotalOf(pool),
    directedMovesToBest: movesToReachTarget(contributions, profile, finalObjective),
    deterministicMovesToBest: movesToReachTarget(deterministicOrder, profile, finalObjective),
    stoppedBy,
  };

  return { pool, steps, stoppedBy, plan, metric };
}
