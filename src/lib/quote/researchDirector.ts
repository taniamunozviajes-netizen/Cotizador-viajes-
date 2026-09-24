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
import { STRATEGIES } from "./strategies/registry";
import { classifyMagnitude, type StrategyContext, type StrategyOutcome } from "./strategies/types";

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

/**
 * Resumen SIN precios de una palanca ya corrida (para que la IA elija la próxima).
 * F4: alias de `StrategyOutcome`, que además trae la MAGNITUD relativa de la mejora
 * ("slight"/"notable"/"large") — categoría, nunca el precio crudo.
 */
export type LeverOutcome = StrategyOutcome;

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
  /**
   * F5: el spike de override de market cerró, así que pos-sweep ya no está
   * gateado por un flag — alcanza con declarar mercados alternativos. Se mantiene
   * `posSweepEnabled` por compatibilidad: si viene en `false`, apaga la palanca.
   */
  posSweepEnabled?: boolean;
  /** Puntos de venta alternativos (ej. ["US", "ES"]). `posMarket` es el atajo de uno. */
  posMarket?: string;
  altMarkets?: string[];
  /** Vecinos por aeropuerto de origen (para alt-airports). Default derivado de metros. */
  neighbors?: Record<string, string[]>;
  /**
   * Backtracking acotado (Item 2.9, R14): cantidad máxima de re-entradas por palanca
   * cuando produce una mejora verificada notable o grande (default 1, tope duro 2).
   */
  maxReentries?: number;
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
  const moves: DirectorMove[] = [];
  if (origins.length === 0 || destinations.length === 0 || !intent.dateWindow?.start) return moves;

  // F4: las palancas viven en el registro de estrategias y cada una declara su
  // costo real en llamadas (fix H4: antes todas costaban 8, plano). multi-market
  // queda fuera del ladder: corre sobre el campeón YA elegido (compareMarkets),
  // no como barrido — meterlo acá multiplicaría las llamadas por destino.
  //
  // F5: pos-sweep ya no necesita flag. Basta con declarar mercados alternativos;
  // `posSweepEnabled: false` sigue apagándola explícitamente.
  const altMarkets =
    opts.posSweepEnabled === false
      ? []
      : Array.from(
          new Set(
            [...(opts.altMarkets ?? []), opts.posMarket]
              .filter((m): m is string => Boolean(m))
              .map((m) => m.toUpperCase()),
          ),
        ).filter((m) => m !== agencyMarket.toUpperCase());

  for (const strategy of STRATEGIES) {
    if (strategy.id === "multi-market") continue;
    for (const destination of destinations) {
      const ctx: StrategyContext = { intent, origins, destination, agencyMarket, neighbors, altMarkets };
      if (!strategy.applies(ctx)) continue;
      const plan = strategy.plan(ctx);
      moves.push({
        lever: strategy.id as ResearchLever,
        destination,
        intent: plan.intent,
        market: plan.market,
        estimatedCalls: strategy.estimateCost(ctx),
        providerKey: strategy.providerKey,
        note: plan.note,
      });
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

/**
 * Suma del objetivo, solo sobre los destinos que YA estaban (`ref`). Sumar destinos
 * nuevos inflaría el total y leería como "empeoró"; la magnitud se mide sobre lo
 * comparable. null si algún destino de referencia todavía no tiene campeón.
 */
function totalOf(objective: Record<string, number>, ref = objective): number | null {
  const keys = Object.keys(ref);
  if (keys.length === 0) return null;
  let sum = 0;
  for (const k of keys) {
    const v = objective[k];
    if (v === undefined) return null;
    sum += v;
  }
  return sum;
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
    let activeIntent: QuoteIntent = { ...intent };
    const maxReentries = Math.min(2, Math.max(0, opts.maxReentries ?? 1));
    const reentries = new Map<ResearchLever, number>();
    const exhausted = new Set<ResearchLever>();
    const history: LeverOutcome[] = [];
    let lastRationale = "";
    let lastSource = "ai";

    const getMovesForLever = (lever: ResearchLever): DirectorMove[] => {
      const origins = activeIntent.route?.origins ?? intent.route?.origins ?? [];
      const neighbors = opts.neighbors ?? defaultNeighbors();
      const altMarkets =
        opts.posSweepEnabled === false
          ? []
          : Array.from(
              new Set(
                [...(opts.altMarkets ?? []), opts.posMarket]
                  .filter((m): m is string => Boolean(m))
                  .map((m) => m.toUpperCase()),
              ),
            ).filter((m) => m !== (opts.agencyMarket ?? "US").toUpperCase());

      const strategy = STRATEGIES.find((s) => s.id === lever);
      if (!strategy || strategy.id === "multi-market") return [];
      const moves: DirectorMove[] = [];
      for (const destination of destinations) {
        const ctx: StrategyContext = {
          intent: activeIntent,
          origins,
          destination,
          agencyMarket: opts.agencyMarket ?? "US",
          neighbors,
          altMarkets,
        };
        if (!strategy.applies(ctx)) continue;
        const plan = strategy.plan(ctx);
        moves.push({
          lever: strategy.id as ResearchLever,
          destination,
          intent: plan.intent,
          market: plan.market,
          estimatedCalls: strategy.estimateCost(ctx),
          providerKey: strategy.providerKey,
          note: plan.note,
        });
      }
      return moves;
    };

    // Corre una palanca entera (todas sus movidas por destino) y registra el outcome.
    const runLever = async (lever: ResearchLever, rationale?: string): Promise<"ok" | "stop"> => {
      const before = objectiveOf(pool);
      const foundBefore = pool.pool.length;
      // Outcome de la palanca: conteo + si mejoró + CUÁNTO (categoría, no precio).
      const outcome = (note: string): StrategyOutcome => {
        const after = objectiveOf(pool);
        return {
          strategy: lever,
          note,
          foundConfirmed: pool.pool.length - foundBefore,
          improved: improved(before, after),
          magnitude: classifyMagnitude(totalOf(before), totalOf(after, before)),
        };
      };

      const moves = getMovesForLever(lever);
      for (const move of moves) {
        const r = await execMove(move, rationale);
        if (r === "stop-budget") {
          stoppedBy = "budget";
          history.push(outcome(move.note));
          exhausted.add(lever);
          return "stop";
        }
        if (r === "stop-plateau") {
          stoppedBy = "plateau";
          history.push(outcome(move.note));
          exhausted.add(lever);
          return "stop";
        }
      }

      const finalOutcome = outcome(moves[0]?.note ?? lever);
      history.push(finalOutcome);

      // Composición de estrategias (Item 2.10): incorpora mejoras al activeIntent
      if (finalOutcome.improved && moves[0]) {
        const winningMove = moves[0];
        if (lever === "widen-dates" && winningMove.intent.dateWindow) {
          activeIntent = {
            ...activeIntent,
            dateWindow: winningMove.intent.dateWindow,
            nightsRange: winningMove.intent.nightsRange ?? activeIntent.nightsRange,
          };
        } else if (lever === "alt-airports" && winningMove.intent.route?.origins) {
          activeIntent = {
            ...activeIntent,
            route: {
              origins: winningMove.intent.route.origins,
              destinations: activeIntent.route?.destinations ?? destinations,
            },
          };
        } else if (lever === "relax-filters" && winningMove.intent.preferences) {
          activeIntent = {
            ...activeIntent,
            preferences: winningMove.intent.preferences,
          };
        }
      }

      // Backtracking acotado (Item 2.9, R14): re-entrada solo ante oportunidad verificada notable/grande
      const reentered = reentries.get(lever) ?? 0;
      const canReenter =
        lever !== "baseline" &&
        finalOutcome.improved &&
        (finalOutcome.magnitude === "notable" || finalOutcome.magnitude === "large") &&
        reentered < maxReentries;

      if (canReenter) {
        reentries.set(lever, reentered + 1);
      } else {
        exhausted.add(lever);
      }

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
      const available = allLevers.filter((l) => !exhausted.has(l));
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
