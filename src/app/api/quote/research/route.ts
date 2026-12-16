/**
 * POST /api/quote/research — research a lo ancho.
 *
 * Dos modos sobre la MISMA intención confirmada:
 *   - Fase 1 (default, SÍNCRONO): una búsqueda por destino (planResearch), pool
 *     scoreado por destino + campeones. Determinista; la IA no fija precios.
 *   - Fase 2 (`?stream=true`): el `researchDirector` corre un ladder de estrategias
 *     y emite pasos por SSE (UI en vivo estilo Cowork), alimentando el mismo pool.
 *
 * Guardas (por qué no cuelga): `planResearch` capea destinos; antes de cada movida se
 * consulta el `ResearchBudget` (llamadas + tiempo); cada movida tiene una cota de
 * tiempo propia. Solo entran celdas `confidence: "confirmed"` (vendibles verificadas).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { buildEnvelope } from "@/lib/flights/envelope";
import { providerFriendlyError } from "@/lib/errors";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
import { runMonthDiscovery } from "@/lib/flights/monthDiscovery";
import { sellableUsdOf } from "@/lib/flights/discovery";
import type { CabinClass, FlightSearchParams } from "@/lib/flights/types";
import { shiftDate } from "@/lib/flights/cheapest";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { PreferenceProfile } from "@/lib/scoring/types";
import { payingPaxOf, totalBudgetProfile } from "@/lib/scoring/budget";
import { planResearch, type ResearchMove } from "@/lib/quote/planResearch";
import { buildResearchPool, type PooledItinerary, type ResearchChampion } from "@/lib/quote/researchPool";
import { enrichChampionsWithHotel } from "@/lib/quote/researchHotel";
import { multiHotelsClient } from "@/lib/hotels/aggregate";
import { cached } from "@/lib/cache";
import {
  ResearchBudget,
  DEFAULT_RESEARCH_BUDGET,
  type ResearchBudgetLimits,
} from "@/lib/quote/researchBudget";
import { runResearchWithDirector, PER_MOVE_TIMEOUT_MS, withTimeout } from "@/lib/quote/runResearch";
import type { ResearchStep } from "@/lib/quote/researchDirector";
import { researchMetricsStore } from "@/lib/quote/researchMetrics";
import type { QuoteIntent } from "@/lib/quote/session";
import { isCallerAbort, throwIfAborted } from "@/lib/flights/searchContext";
import { sseResponse } from "@/lib/sse";
import { withRequest, type RequestContext } from "@/lib/requestContext";

const weightsSchema = z
  .object({
    price: z.number().min(0).finite(),
    duration: z.number().min(0).finite(),
    stops: z.number().min(0).finite(),
    schedule: z.number().min(0).finite(),
    hotel: z.number().min(0).finite().optional(),
  })
  .partial();

const constraintsSchema = z
  .object({
    maxStops: z.number().int().min(0).nullable().optional(),
    maxLayoverHours: z.number().min(0).nullable().optional(),
    budgetUsdMax: z.number().min(0).nullable().optional(),
    budgetPer: z.enum(["person", "total"]).optional(),
    noSelfTransfer: z.boolean().optional(),
    noOvernight: z.boolean().optional(),
    excludeDepartureWeekdays: z.array(z.number().int().min(0).max(6)).optional(),
    excludeReturnWeekdays: z.array(z.number().int().min(0).max(6)).optional(),
  })
  .optional();

const preferencesSchema = z
  .object({
    weights: weightsSchema.optional(),
    constraints: constraintsSchema,
  })
  .optional();

/** Body: la intención confirmada (misma forma que arma TripBrief). */
const bodySchema = z.object({
  intent: z.object({
    route: z
      .object({ origins: z.array(z.string()), destinations: z.array(z.string()) })
      .optional(),
    dateWindow: z.object({ start: z.string(), windowDays: z.number().int().positive() }).optional(),
    nightsRange: z.object({ min: z.number().int().min(0), max: z.number().int().min(0) }).optional(),
    passengers: z
      .object({
        adults: z.number().int().min(1),
        children: z.number().int().min(0),
        infantsInSeat: z.number().int().min(0),
        infantsOnLap: z.number().int().min(0),
      })
      .optional(),
    preferences: preferencesSchema,
  }),
  /** F5: punto de venta explícito (ISO-2). Si no viene, el default de la agencia. */
  market: z.string().length(2).optional(),
  /** F5: mercados alternativos del ladder. Cada uno cuesta llamadas: se capea a 2. */
  altMarkets: z.array(z.string().length(2)).max(2).optional(),
});

/** Proveedor reservable "principal" para presupuestar (hoy Ignav). */
const RESERVABLE_BUDGET_KEY = "ignav";

/**
 * Suma un hotel representativo + el total vuelo+hotel en USD a cada campeón (Fase 1).
 * Best-effort: cualquier fallo deja los campeones solo-vuelo (no rompe el research).
 */
async function withHotels(
  champions: ResearchChampion[],
  intent: QuoteIntent,
  agency: ReturnType<typeof agencyConfig>,
): Promise<ResearchChampion[]> {
  if (champions.length === 0) return champions;
  try {
    return await enrichChampionsWithHotel(
      champions,
      {
        guests: intent.passengers?.adults ?? 2,
        market: agency.defaultMarket,
        currency: agency.defaultCurrency,
        cacheTtlMs: agency.cacheTtlMs,
      },
      multiHotelsClient,
      cached,
    );
  } catch {
    return champions;
  }
}

/** FlightSearchParams de una movida (un origen, un destino). */
function paramsForMove(move: ResearchMove, agency: ReturnType<typeof agencyConfig>): FlightSearchParams {
  const f = move.plan.flight;
  const origin = f.origins[0] ?? "";
  const nightsMin = f.nightsMin ?? 1;
  return {
    origin,
    destination: move.destination,
    departureDate: f.departureDate,
    // returnDate base (solo referencia de duración; el barrido usa nightsMin/Max).
    returnDate: shiftDate(f.departureDate, nightsMin),
    adults: f.adults,
    children: f.children,
    infantsInSeat: f.infantsInSeat,
    infantsOnLap: f.infantsOnLap,
    cabinClass: f.cabinClass as CabinClass,
    maxStops: f.maxStops,
    maxPrice: null,
    market: f.market,
    currency: agency.defaultCurrency,
  };
}

/** Paso de la traza (para que la UI muestre qué se hizo / qué se saltó). */
interface TraceStep {
  destination: string;
  status: "ran" | "skipped";
  reason?: string;
  source?: string;
  estimatedCalls: number;
  confirmedFound?: number;
}

export const POST = withRequest("quote/research", async (req, rc) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Intención inválida para el research.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  // El research es SIEMPRE una exploración "mes × noches": si el brief no trajo
  // ventana/noches (ej. la IA cayó a heurística), se completan con defaults sanos
  // para que la forma sea "month". La fecha de salida sí es obligatoria.
  const raw = parsed.data.intent as QuoteIntent;
  const intent: QuoteIntent = {
    ...raw,
    dateWindow: raw.dateWindow?.start
      ? { start: raw.dateWindow.start, windowDays: raw.dateWindow.windowDays || 30 }
      : raw.dateWindow,
    nightsRange: raw.nightsRange ?? { min: 7, max: 10 },
  };
  const agency = agencyConfig();
  const providers = enabledFlightProviders();

  // Fase 2/3: modo streaming (director + ladder + pasos en vivo por SSE).
  const url = new URL(req.url);
  const stream = url.searchParams.get("stream") === "true";
  const hybrid = url.searchParams.get("hybrid") === "true"; // parkeado (rankLadder)
  const directed = url.searchParams.get("directed") === "true"; // Fase 3: IA elige la próxima palanca
  if (stream) {
    return streamResearch(intent, providers, agency, hybrid, directed, rc, {
      agencyMarket: parsed.data.market?.toUpperCase(),
      altMarkets: parsed.data.altMarkets?.map((m) => m.toUpperCase()),
    });
  }

  // Presupuesto de Fase 1 (llamadas + tiempo + destinos). Acota amplitud y latencia.
  const limits: ResearchBudgetLimits = DEFAULT_RESEARCH_BUDGET;
  const budget = new ResearchBudget(limits);

  const plan = planResearch(intent, { market: agency.defaultMarket }, {
    maxDestinations: budget.destinationsAllowed(),
  });

  if (!plan.executable) {
    return NextResponse.json(
      {
        error: {
          code: "not_executable",
          message: `Falta completar: ${plan.missing.join(" y ")}.`,
          missing: plan.missing,
        },
      },
      { status: 422 },
    );
  }

  // Restricciones sin pesos (ej. solo "sin nocturnos") no deben dejar el ranking sin pesos.
  // El presupuesto por persona se lleva a total del grupo (lo que cuesta el vuelo).
  const profile: PreferenceProfile = totalBudgetProfile(
    {
      ...intent.preferences,
      weights: { ...DEFAULT_WEIGHTS, ...intent.preferences?.weights },
    },
    payingPaxOf(intent.passengers),
  );
  const inputs: PooledItinerary[] = [];
  const trace: TraceStep[] = [];

  try {
    for (const move of plan.moves) {
      // Solo modo mes en Fase 1 (research = amplitud sobre ventana × noches).
      if (move.plan.shape !== "month") {
        trace.push({
          destination: move.destination,
          status: "skipped",
          reason: "necesita ventana de fechas + rango de noches",
          estimatedCalls: move.estimatedCalls,
        });
        continue;
      }
      // Guarda: ¿entra en el presupuesto (llamadas + tiempo)?
      if (!budget.canAfford(RESERVABLE_BUDGET_KEY, move.estimatedCalls)) {
        trace.push({
          destination: move.destination,
          status: "skipped",
          reason: budget.expired() ? "tiempo de research agotado" : "presupuesto de llamadas agotado",
          estimatedCalls: move.estimatedCalls,
        });
        continue;
      }

      const params = paramsForMove(move, agency);
      const f = move.plan.flight;
      // Cota por movida: min(cota fija, tiempo de reloj restante). Acota la respuesta.
      const moveMs = Math.min(PER_MOVE_TIMEOUT_MS, Math.max(1_000, budget.timeLeftMs()));
      const result = await withTimeout(
        runMonthDiscovery(
          params,
          {
            startDate: f.departureDate,
            windowDays: f.windowDays ?? 30,
            nightsMin: f.nightsMin ?? 1,
            nightsMax: f.nightsMax ?? f.nightsMin ?? 1,
          },
          providers,
          agency,
          undefined,
          undefined,
          { signal: rc.signal, requestId: rc.requestId },
        ),
        moveMs,
      );
      budget.spend(RESERVABLE_BUDGET_KEY, move.estimatedCalls);
      if (!result) {
        trace.push({
          destination: move.destination,
          status: "skipped",
          reason: `la búsqueda excedió el tiempo (${(moveMs / 1000).toFixed(0)}s)`,
          estimatedCalls: move.estimatedCalls,
        });
        continue;
      }
      const { grid, source } = result;

      // SOLO celdas confirmadas (vendibles verificadas) entran al pool.
      let confirmedFound = 0;
      for (const c of grid.cells) {
        const sellableUsd = sellableUsdOf(c);
        if (c.confidence !== "confirmed" || sellableUsd == null) continue;
        confirmedFound++;
        inputs.push({
          destination: move.destination,
          signature: `${move.destination}|${c.departureDate}|${c.nights}|${c.source ?? source}`,
          candidate: {
            id: `${move.destination}|${c.departureDate}|${c.nights}`,
            priceUsd: sellableUsd,
            durationMinutes: c.durationMinutes ?? null,
            stops: c.stops ?? 0,
            overnight: c.overnight ?? false,
            selfTransfer: c.selfTransfer ?? false,
            confidence: "confirmed",
          },
          display: {
            origin: params.origin,
            destinationAirport: move.destination,
            departureDate: c.departureDate,
            returnDate: c.returnDate,
            nights: c.nights,
            stops: c.stops ?? 0,
            durationMinutes: c.durationMinutes ?? null,
            provider: c.source ?? source,
          },
        });
      }
      trace.push({
        destination: move.destination,
        status: "ran",
        source,
        estimatedCalls: move.estimatedCalls,
        confirmedFound,
      });
    }

    const pool = buildResearchPool(inputs, profile);
    const champions = await withHotels(pool.champions, intent, agency);

    return NextResponse.json({
      byDestination: pool.byDestination,
      champions,
      destinationsConsidered: pool.destinationsConsidered,
      droppedNotConfirmed: pool.droppedNotConfirmed,
      droppedDuplicate: pool.droppedDuplicate,
      trace,
      plan: {
        destinationsRequested: plan.destinationsRequested,
        cappedDestinations: plan.cappedDestinations,
      },
      budgetSpent: budget.snapshot(),
      envelope: buildEnvelope("discovery", providers.map((p) => p.id)),
    });
  } catch (err) {
    const friendly = providerFriendlyError(err, "ignav");
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});

/**
 * Fase 2 (streaming): corre el director y emite pasos por SSE. Cada movida llega como
 * `event: step`; al terminar, `event: result` con el pool final; ante error, `event:
 * error`. El cliente lee con EventSource-style parsing (o fetch + ReadableStream).
 */
function streamResearch(
  intent: QuoteIntent,
  providers: ReturnType<typeof enabledFlightProviders>,
  agency: ReturnType<typeof agencyConfig>,
  hybrid: boolean,
  directed: boolean,
  rc: RequestContext,
  /** F5: punto de venta y mercados alternativos pedidos explícitamente. */
  markets: { agencyMarket?: string; altMarkets?: string[] } = {},
): Response {
  // `signal` se aborta si el cliente cancela o cierra la pestaña: el director no
  // arranca más movidas (pagas) y las búsquedas en vuelo se cortan.
  return sseResponse(rc.signal, async (send, signal) => {
    try {
      const result = await runResearchWithDirector(
        intent,
        providers,
        agency,
        {
          perMoveMs: PER_MOVE_TIMEOUT_MS,
          hybrid,
          directed,
          agencyMarket: markets.agencyMarket,
          altMarkets: markets.altMarkets,
          ctx: { signal, requestId: rc.requestId },
        },
        {
          onStep: (step: ResearchStep) => send("step", step),
          onPlan: (plan) => send("plan", plan), // Fase 3: decisión de la IA (adaptativa)
        },
      );
      throwIfAborted(signal);
      // Registra la métrica de valor (directed vs. determinista) para poder comparar.
      researchMetricsStore.record(result.metric);
      const champions = await withHotels(result.pool.champions, intent, agency);
      send("result", {
        byDestination: result.pool.byDestination,
        champions,
        destinationsConsidered: result.pool.destinationsConsidered,
        droppedNotConfirmed: result.pool.droppedNotConfirmed,
        droppedDuplicate: result.pool.droppedDuplicate,
        stoppedBy: result.stoppedBy,
        steps: result.steps,
        plan: result.plan,
        metric: result.metric,
        envelope: buildEnvelope("discovery", providers.map((p) => p.id)),
      });
    } catch (err) {
      if (isCallerAbort(err, signal)) {
        rc.log.info("research.cancelled");
        return;
      }
      rc.log.error("research.stream", { status: "error", error: err });
      const friendly = providerFriendlyError(err, "ignav");
      send("error", { error: friendly });
    }
  });
}
