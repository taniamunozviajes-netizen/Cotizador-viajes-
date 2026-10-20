/**
 * runResearch — orquestación server-side del research (Fase 2).
 *
 * Conecta el `researchDirector` (cerebro puro) con la red real: un EXECUTOR que corre
 * `runMonthDiscovery` por movida (con cota de tiempo), y extrae SOLO las celdas
 * CONFIRMADAS (vendibles verificadas) como itinerarios del pool. Lo usan la ruta
 * `/api/quote/research?stream=true` y el tool MCP `run_research`.
 *
 * Server-only (importa monthDiscovery/providers). El director sigue siendo puro; acá
 * vive el efecto de red, inyectado a través de `deps.runMove`.
 */

import type { agencyConfig } from "@/lib/config";
import { runMonthDiscovery } from "@/lib/flights/monthDiscovery";
import { sellableUsdOf, type DiscoveryGrid } from "@/lib/flights/discovery";
import type { CabinClass, FlightProvider, FlightSearchParams, SearchContext } from "@/lib/flights/types";
import { throwIfAborted } from "@/lib/flights/searchContext";
import { shiftDate } from "@/lib/flights/cheapest";
import type { PreferenceProfile } from "@/lib/scoring/types";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { PooledItinerary } from "./researchPool";
import {
  runResearchDirector,
  type DirectorMove,
  type DirectorOptions,
  type DirectorPlan,
  type DirectorResult,
  type ResearchStep,
} from "./researchDirector";
import { rankLadder, type LadderMoveInfo } from "@/lib/ai/rankLadder";
import { makeChooseNextLever } from "@/lib/ai/chooseNextMove";
import { callOpenRouter } from "@/lib/ai/openrouter";
import { payingPaxOf, totalBudgetProfile, totalBudgetUsd } from "@/lib/scoring/budget";
import { ResearchBudget, DEFAULT_RESEARCH_BUDGET, type ResearchBudgetLimits } from "./researchBudget";
import type { QuoteIntent } from "./session";

/** Cota de tiempo por movida (ms): acota la respuesta aunque un sweep sea lento. */
export const PER_MOVE_TIMEOUT_MS = 15_000;

/** Corre una promesa con timeout; `null` si no resolvió a tiempo. */
export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([p.then((v) => v), timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/** FlightSearchParams de una movida para UN origen concreto. */
function paramsFor(move: DirectorMove, origin: string, agency: ReturnType<typeof agencyConfig>): FlightSearchParams {
  const pax = move.intent.passengers;
  const nightsMin = move.intent.nightsRange?.min ?? 1;
  return {
    origin,
    destination: move.destination,
    departureDate: move.intent.dateWindow?.start ?? "",
    returnDate: shiftDate(move.intent.dateWindow?.start ?? "", nightsMin),
    adults: pax?.adults ?? 1,
    children: pax?.children ?? 0,
    infantsInSeat: pax?.infantsInSeat ?? 0,
    infantsOnLap: pax?.infantsOnLap ?? 0,
    cabinClass: "economy" as CabinClass,
    maxStops: move.intent.preferences?.constraints?.maxStops ?? null,
    maxPrice: null,
    market: move.market,
    currency: agency.defaultCurrency,
  };
}

/** Extrae los itinerarios CONFIRMADOS de una grilla como candidatos del pool. */
function confirmedFromGrid(
  grid: DiscoveryGrid,
  source: string,
  destination: string,
  origin: string,
): PooledItinerary[] {
  const out: PooledItinerary[] = [];
  for (const c of grid.cells) {
    const sellableUsd = sellableUsdOf(c);
    if (c.confidence !== "confirmed" || sellableUsd == null) continue;
    const src = c.source ?? source;
    const cellKey = `${destination}|${origin}|${c.departureDate}|${c.nights}|${src}`;
    out.push({
      destination,
      signature: cellKey,
      candidate: {
        id: cellKey,
        priceUsd: sellableUsd,
        durationMinutes: c.durationMinutes ?? null,
        stops: c.stops ?? 0,
        overnight: c.overnight ?? false,
        selfTransfer: c.selfTransfer ?? false,
        confidence: "confirmed",
      },
      display: {
        origin,
        destinationAirport: destination,
        departureDate: c.departureDate,
        returnDate: c.returnDate,
        nights: c.nights,
        stops: c.stops ?? 0,
        durationMinutes: c.durationMinutes ?? null,
        provider: c.source ?? source,
      },
    });
  }
  return out;
}

/**
 * Crea el executor real de movidas: corre `runMonthDiscovery` por cada origen de la
 * movida (acotado por `perMoveMs`), fusiona y devuelve solo confirmados. Multi-origen
 * cubre la palanca alt-airports; el timeout evita que un sweep lento cuelgue.
 */
export function makeMoveExecutor(
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  perMoveMs: number = PER_MOVE_TIMEOUT_MS,
  ctx?: SearchContext,
): (move: DirectorMove) => Promise<PooledItinerary[]> {
  return async (move) => {
    // Cancelado por el cliente: no arranca la movida (el director propaga el error).
    throwIfAborted(ctx?.signal);
    const origins = (move.intent.route?.origins ?? []).slice(0, 3); // acota alt-airports
    if (origins.length === 0 || !move.intent.dateWindow?.start) return [];
    const nr = move.intent.nightsRange;
    const per = Math.max(2_000, Math.floor(perMoveMs / origins.length));
    const all: PooledItinerary[] = [];
    for (const origin of origins) {
      throwIfAborted(ctx?.signal);
      const params = paramsFor(move, origin, agency);
      // La cota por movida NO cancela (las búsquedas tardías terminan y quedan en
      // cache); solo el aborto del cliente corta el trabajo.
      const res = await withTimeout(
        runMonthDiscovery(
          params,
          {
            startDate: move.intent.dateWindow.start,
            windowDays: move.intent.dateWindow.windowDays ?? 30,
            nightsMin: nr?.min ?? 1,
            nightsMax: nr?.max ?? nr?.min ?? 1,
            // Lo que el presupuesto cobra por movida, repartido entre orígenes.
            cap: Math.max(2, Math.ceil(move.estimatedCalls / origins.length)),
            // Un poco antes que la cota de la movida: se queda con lo que llegó.
            deadlineMs: Math.max(1_000, per - 500),
          },
          providers,
          agency,
          undefined,
          undefined,
          ctx,
        ),
        per,
      );
      throwIfAborted(ctx?.signal);
      if (res) all.push(...confirmedFromGrid(res.grid, res.source, move.destination, origin));
    }
    return all;
  };
}

export interface RunResearchOptions extends DirectorOptions {
  limits?: ResearchBudgetLimits;
  perMoveMs?: number;
  now?: () => number;
  /** Fase 3 (parkeado): la IA reordena/poda el ladder de una (rankLadder). Default false. */
  hybrid?: boolean;
  /** Cancelación + correlación de logs (el signal del request). */
  ctx?: SearchContext;
  /**
   * Fase 3: orquestación ADAPTATIVA — la IA elige la próxima palanca tras cada una,
   * mirando un resumen SIN precios. Medida (no default). Tiene prioridad sobre `hybrid`.
   */
  directed?: boolean;
}

/** Callbacks de streaming/UI. */
export interface RunResearchCallbacks {
  onStep?: (step: ResearchStep) => void;
  onPlan?: (plan: DirectorPlan) => void;
}

/** Adaptador: `rankMoves` del director respaldado por el LLM (`rankLadder`). */
function makeRankMoves(intent: QuoteIntent): DirectorOptions["rankMoves"] {
  return async (moves: DirectorMove[]) => {
    const info: LadderMoveInfo[] = moves.map((m, i) => ({
      index: i,
      lever: m.lever,
      destination: m.destination,
      note: m.note,
    }));
    const { order, rationale, source } = await rankLadder(
      info,
      {
        origins: intent.route?.origins ?? [],
        destinations: intent.route?.destinations ?? [],
        budgetUsdMax: totalBudgetUsd(intent.preferences?.constraints, payingPaxOf(intent.passengers)),
      },
      callOpenRouter,
    );
    return { moves: order.map((i) => moves[i]), rationale, source };
  };
}

/**
 * Corre el research completo con el director + executor real. `onStep` recibe cada
 * paso; `onPlan` el plan del cerebro híbrido (si `hybrid`). Devuelve el `DirectorResult`.
 */
export async function runResearchWithDirector(
  intent: QuoteIntent,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  opts: RunResearchOptions = {},
  cb: RunResearchCallbacks = {},
): Promise<DirectorResult> {
  // Restricciones sin pesos (ej. solo "sin nocturnos") no deben dejar el ranking sin pesos.
  const profile: PreferenceProfile = totalBudgetProfile(
    {
      ...intent.preferences,
      weights: { ...DEFAULT_WEIGHTS, ...intent.preferences?.weights },
    },
    payingPaxOf(intent.passengers),
  );
  const limits = opts.limits ?? DEFAULT_RESEARCH_BUDGET;
  const budget = new ResearchBudget(limits, opts.now);
  const runMove = makeMoveExecutor(providers, agency, opts.perMoveMs, opts.ctx);
  return runResearchDirector(
    intent,
    profile,
    budget,
    { runMove, onStep: cb.onStep, onPlan: cb.onPlan },
    {
      maxDestinations: opts.maxDestinations ?? limits.maxDestinations,
      agencyMarket: opts.agencyMarket ?? agency.defaultMarket,
      plateauPatience: opts.plateauPatience,
      posSweepEnabled: opts.posSweepEnabled,
      posMarket: opts.posMarket,
      altMarkets: opts.altMarkets,
      neighbors: opts.neighbors,
      // `directed` (adaptativo) tiene prioridad; si no, el `hybrid` parkeado (rankMoves).
      chooseNext: opts.directed ? makeChooseNextLever(callOpenRouter) : undefined,
      rankMoves: !opts.directed && opts.hybrid ? makeRankMoves(intent) : undefined,
    },
  );
}
