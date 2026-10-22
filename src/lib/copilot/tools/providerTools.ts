/**
 * Tools que llaman a las rutas de la API (y por ellas a los proveedores). Arman el
 * MISMO body que la tool homónima del servidor MCP (`mcp-server/index.mjs`) y guardan
 * lo que vuelve como un registro de búsqueda con su dataset, su fuente y su costo.
 */

import { z } from "zod";
import type { FlightResult } from "@/lib/flights/types";
import { DEFAULT_RESEARCH_BUDGET } from "@/lib/quote/researchBudget";
import { MAX_MARKETS } from "@/lib/flights/compareMarkets";
import { buildSearchRecord, findOffer, findRow, searchStateReducer, type GridCell, type NewSearch, type QuoteSearchState } from "../state";
import { queryFlights } from "../query";
import { explicitPrices, explicitRow, explicitUsd, payingPax, searchPax } from "../pricing";
import { checkDates, checkIata, checkPax, emptyGuard, type GuardResult } from "../guards";
import { pickDisplayResults } from "../workspaceView";
import { cabinClass, iata, isoDate, market, paxFields } from "./schemas";
import { ToolError, defineTool, type ToolContext } from "./types";

/** US$ por llamada (los mismos números que el presupuesto del research). */
const COST = DEFAULT_RESEARCH_BUDGET.costPerCallUsd as Record<string, number>;
const IGNAV_USD = COST.ignav ?? 0.002;
const REFERENCE_USD = COST.apify ?? 0.001;
/** Combinaciones hasta las que /api/flights suma las fuentes de referencia (REFERENCE_COMBO_CAP). */
const REFERENCE_COMBO_CAP = 4;
/** Celdas que el modo mes verifica en Ignav (MONTH_TOP_K de discovery). */
const MONTH_TOP_K = 8;

const round4 = (n: number) => Math.round(n * 10000) / 10000;

function throwIfGuard(g: GuardResult): string[] {
  if (g.errors.length) throw new ToolError("guard", g.errors.join(" "), { errors: g.errors, warnings: g.warnings });
  return g.warnings;
}

function paxOf(ctx: ToolContext, a: { adults?: number; children?: number; infantsInSeat?: number; infantsOnLap?: number }) {
  const p = ctx.trip.passengers;
  return {
    adults: a.adults ?? p?.adults ?? 1,
    children: a.children ?? p?.children ?? 0,
    infantsInSeat: a.infantsInSeat ?? p?.infantsInSeat ?? 0,
    infantsOnLap: a.infantsOnLap ?? p?.infantsOnLap ?? 0,
  };
}

function record(ctx: ToolContext, s: Omit<NewSearch, "id" | "at">): { state: QuoteSearchState; id: string } {
  const id = ctx.newId("s");
  const rec = buildSearchRecord({ ...s, id, at: ctx.now });
  return { state: searchStateReducer(ctx.state, { type: "ADD_SEARCH", search: rec }), id };
}

/** La oferta cruda de un id del dataset; sin ella no se puede verificar ni comparar. */
function offerOrThrow(state: QuoteSearchState, id: string): FlightResult {
  const offer = findOffer(state, id);
  if (!offer) {
    throw new ToolError(
      "not_found",
      findRow(state, id)
        ? `La oferta ${id} está en el dataset pero no se guardó completa: hay que volver a buscarla.`
        : `No hay ninguna oferta con id ${id} en las búsquedas de esta cotización.`,
    );
  }
  return offer;
}

// ---------------------------------------------------------------- search_flights

const searchFlightsInput = z
  .object({
    origins: z.array(iata).min(1).max(4),
    destinations: z.array(iata).min(1).max(4),
    departureDate: isoDate.optional(),
    /** Solo ida por días: una búsqueda por fecha (todos los vuelos de un mes). */
    departureDates: z.array(isoDate).min(1).max(60).optional(),
    returnDate: isoDate.optional(),
    ...paxFields,
    cabinClass: cabinClass.optional(),
    maxStops: z.number().int().min(0).max(2).nullable().optional(),
    market: market.optional(),
  })
  .strict()
  .refine((a) => a.departureDate || a.departureDates?.length, { message: "Falta departureDate o departureDates." })
  .refine((a) => !(a.returnDate && a.departureDates?.length), {
    message: "Una ventana de fechas (departureDates) es solo ida: sin returnDate.",
  });

type SearchFlightsArgs = z.output<typeof searchFlightsInput>;

function combosOf(a: SearchFlightsArgs): number {
  return a.origins.length * a.destinations.length * Math.max(1, a.departureDates?.length ?? 1);
}

/** Ignav por combinación + referencia solo en búsquedas chicas (como /api/flights). */
export function estimateSearchUsd(combos: number): number {
  return round4(combos * IGNAV_USD + (combos <= REFERENCE_COMBO_CAP ? combos * REFERENCE_USD : 0));
}

export const searchFlights = defineTool({
  name: "search_flights",
  description:
    "Busca vuelos reales (Ignav reservable + referencia ITA/Google en búsquedas chicas). Con departureDates (solo ida) recorre " +
    "todas las fechas de un período. Guarda el DATASET completo en el estado y devuelve un resumen + top 5: para analizarlo usá query_flights (gratis).",
  input: searchFlightsInput,
  cost: { kind: "paid", estimateUsd: (a: SearchFlightsArgs) => estimateSearchUsd(combosOf(a)) },
  readOnly: false,
  apiPath: "/api/flights",
  async run(a, ctx) {
    const pax = paxOf(ctx, a);
    const g = emptyGuard();
    checkIata(a.origins, "Origen", g);
    checkIata(a.destinations, "Destino", g);
    const dates = a.departureDates ? [...new Set(a.departureDates)].sort() : undefined;
    const departureDate = dates?.[0] ?? (a.departureDate as string);
    checkDates({ departureDate, returnDate: a.returnDate, departureDates: dates }, ctx.today, g);
    checkPax(pax, g);
    if (combosOf(a) > 60) g.errors.push(`Son ${combosOf(a)} combinaciones (aeropuertos × fechas); el tope es 60.`);
    const warnings = throwIfGuard(g);

    const futureDates = dates?.filter((d) => d >= ctx.today);
    const body = {
      origins: a.origins,
      destinations: a.destinations,
      departureDate: futureDates?.[0] ?? departureDate,
      ...(a.returnDate ? { returnDate: a.returnDate } : {}),
      ...(futureDates?.length ? { departureDates: futureDates } : {}),
      ...pax,
      cabinClass: a.cabinClass ?? "economy",
      ...(a.maxStops !== undefined ? { maxStops: a.maxStops } : {}),
      ...(a.market ? { market: a.market } : {}),
    };
    const estimate = estimateSearchUsd(combosOf({ ...a, departureDates: futureDates }));
    let data: { results?: FlightResult[]; combosRun?: number; combosFailed?: number; capped?: boolean };
    try {
      data = (await ctx.api("/api/flights", body, ctx.signal)) as typeof data;
    } catch (err) {
      // Lo que falló igual pudo haber gastado: se registra con el costo estimado.
      const { state } = record(ctx, { tool: "search_flights", params: body, costUsd: estimate, status: "error", error: String((err as Error).message) });
      throw Object.assign(err as Error, { state });
    }
    const costUsd = typeof data.combosRun === "number" ? estimateSearchUsd(data.combosRun) : estimate;
    const { state, id } = record(ctx, {
      tool: "search_flights",
      params: body,
      costUsd,
      results: data.results ?? [],
      summary: { combosRun: data.combosRun, combosFailed: data.combosFailed, capped: data.capped },
    });
    const rec = state.searches[state.searches.length - 1];
    const q = queryFlights(rec.rows, { limit: 5 });
    const results = data.results ?? [];
    return {
      state,
      spentUsd: costUsd,
      warnings,
      display: { kind: "flights", searchId: id, tool: "search_flights", params: body, results: pickDisplayResults(results), total: results.length },
      output: {
        searchId: id,
        itineraries: rec.rows.length,
        dates: dates ? futureDates?.length : 1,
        sources: rec.sources,
        combosFailed: data.combosFailed ?? 0,
        truncated: rec.truncated,
        pax: payingPax(pax),
        prices: explicitPrices(q.prices, payingPax(pax)),
        top: q.top.map((r) => explicitRow(r, payingPax(pax))),
        hint: "Analizá el dataset con query_flights (searchIds: [searchId]); no vuelvas a buscar para filtrar u ordenar.",
      },
    };
  },
});

// ---------------------------------------------------------------- explore_dates

const exploreDatesInput = z
  .object({
    origin: iata,
    destination: iata,
    startDate: isoDate,
    windowDays: z.number().int().min(1).max(60),
    nightsMin: z.number().int().min(1).max(60),
    nightsMax: z.number().int().min(1).max(60),
    ...paxFields,
    cabinClass: cabinClass.optional(),
    market: market.optional(),
  })
  .strict()
  .refine((a) => a.nightsMin <= a.nightsMax, { message: "nightsMin no puede ser mayor que nightsMax." });

interface DiscoveryCellLike {
  departureDate: string;
  returnDate: string;
  nights: number;
  price: number | null;
  currency: string | null;
  priceUsd?: number | null;
  priceKind?: "reference" | "sellable";
  sellableUsd?: number | null;
}

/** Celdas de la grilla por fuente: el mínimo de referencia y el vendible verificado van por separado. */
export function gridCellsOf(cells: DiscoveryCellLike[]): GridCell[] {
  const out: GridCell[] = [];
  for (const c of cells) {
    const usd = typeof c.priceUsd === "number" ? c.priceUsd : (c.currency ?? "USD").toUpperCase() === "USD" ? c.price : null;
    out.push({
      departureDate: c.departureDate,
      returnDate: c.returnDate,
      nights: c.nights,
      priceUsd: usd,
      source: c.priceKind === "sellable" ? "bookable" : "reference",
    });
    if (c.priceKind !== "sellable" && typeof c.sellableUsd === "number") {
      out.push({ departureDate: c.departureDate, returnDate: c.returnDate, nights: c.nights, priceUsd: c.sellableUsd, source: "bookable" });
    }
  }
  return out;
}

export const exploreDates = defineTool({
  name: "explore_dates",
  description:
    "Grilla salida × noches de una ventana (estilo ITA): precio mínimo ESTIMADO de referencia por celda y las mejores celdas " +
    "verificadas como vendibles. Para elegir fechas; el detalle de vuelos de una celda sale de search_flights.",
  input: exploreDatesInput,
  cost: { kind: "paid", estimateUsd: () => round4(MONTH_TOP_K * IGNAV_USD) },
  readOnly: false,
  apiPath: "/api/flights/discovery",
  async run(a, ctx) {
    const pax = paxOf(ctx, a);
    const g = emptyGuard();
    checkIata([a.origin], "Origen", g);
    checkIata([a.destination], "Destino", g);
    checkDates({ departureDate: a.startDate, windowDays: a.windowDays }, ctx.today, g);
    checkPax(pax, g);
    const warnings = throwIfGuard(g);
    const body = {
      origin: a.origin,
      destination: a.destination,
      departureDate: a.startDate,
      startDate: a.startDate,
      windowDays: a.windowDays,
      nightsMin: a.nightsMin,
      nightsMax: a.nightsMax,
      ...pax,
      cabinClass: a.cabinClass ?? "economy",
      ...(a.market ? { market: a.market } : {}),
    };
    const costUsd = round4(MONTH_TOP_K * IGNAV_USD);
    let data: { cells?: DiscoveryCellLike[]; cheapest?: unknown; bestValue?: unknown; cheapestSellable?: unknown; source?: string; priceBasis?: string };
    try {
      data = (await ctx.api("/api/flights/discovery", body, ctx.signal)) as typeof data;
    } catch (err) {
      const { state } = record(ctx, { tool: "explore_dates", params: body, costUsd, status: "error", error: String((err as Error).message) });
      throw Object.assign(err as Error, { state });
    }
    const grid = gridCellsOf(data.cells ?? []);
    const summary = {
      source: data.source,
      priceBasis: data.priceBasis ?? "reference",
      cheapestReference: data.cheapest ?? null,
      cheapestBookable: data.cheapestSellable ?? null,
      bestValue: data.bestValue ?? null,
    };
    const { state, id } = record(ctx, { tool: "explore_dates", params: body, costUsd, grid, summary });
    return {
      state,
      spentUsd: costUsd,
      warnings,
      display: { kind: "grid", searchId: id, tool: "explore_dates", params: body, grid: data as Record<string, unknown> },
      output: {
        searchId: id,
        pax: payingPax(pax),
        ...(explicitUsd(summary, payingPax(pax)) as typeof summary),
        cellsWithPrice: grid.filter((c) => c.source === "reference" && c.priceUsd !== null).length,
        verifiedCells: grid.filter((c) => c.source === "bookable").length,
        totalCells: data.cells?.length ?? 0,
        note: "El mínimo de referencia es ESTIMADO (no vendible); los vendibles verificados van aparte. Precios: total del grupo (totalUsd) y por persona (perPersonUsd).",
      },
    };
  },
});

// ---------------------------------------------------------------- verify_price

export const verifyPrice = defineTool({
  name: "verify_price",
  description:
    "Verifica si una oferta del dataset sigue disponible y si cambió de precio (status confirmed | changed | gone | unverifiable). " +
    "Nunca presentes como vendible una tarifa sin verificar.",
  input: z.object({ id: z.string().min(1), market: market.optional() }).strict(),
  cost: { kind: "paid", estimateUsd: () => IGNAV_USD },
  readOnly: false,
  apiPath: "/api/flights/verify",
  async run(a, ctx) {
    const offer = offerOrThrow(ctx.state, a.id);
    const body = { offer, pax: paxOf(ctx, {}), ...(a.market ? { market: a.market } : {}) };
    const data = (await ctx.api("/api/flights/verify", body, ctx.signal)) as { outcome?: Record<string, unknown> };
    const { state, id } = record(ctx, {
      tool: "verify_price",
      params: { id: a.id, market: a.market },
      costUsd: IGNAV_USD,
      summary: { itineraryId: a.id, outcome: data.outcome ?? null },
    });
    // Al modelo: el resultado sin la oferta cruda, con el precio anterior y el actual en total y por persona.
    const { offer: _verified, ...outcome } = data.outcome ?? {};
    const pax = payingPax(body.pax);
    return { state, spentUsd: IGNAV_USD, output: { searchId: id, itineraryId: a.id, pax, ...(explicitUsd(outcome, pax) as Record<string, unknown>) } };
  },
});

// ---------------------------------------------------------------- compare_markets

export const compareMarkets = defineTool({
  name: "compare_markets",
  description:
    "Re-cotiza una oferta del dataset en otros mercados (POS) y compara en USD. Un precio de otro mercado SIN verificar es " +
    "solo referencia (kind: reference), nunca precio de venta.",
  input: z
    .object({ id: z.string().min(1), markets: z.array(market).min(1).max(MAX_MARKETS).optional() })
    .strict(),
  cost: { kind: "paid", estimateUsd: (a: { markets?: string[] }) => round4((a.markets?.length ?? MAX_MARKETS) * IGNAV_USD) },
  readOnly: false,
  apiPath: "/api/flights/compare-markets",
  async run(a, ctx) {
    const offer = offerOrThrow(ctx.state, a.id);
    const body = { offer, pax: paxOf(ctx, {}), ...(a.markets ? { markets: a.markets } : {}) };
    const data = (await ctx.api("/api/flights/compare-markets", body, ctx.signal)) as { result?: unknown };
    const costUsd = round4((a.markets?.length ?? MAX_MARKETS) * IGNAV_USD);
    const { state, id } = record(ctx, {
      tool: "compare_markets",
      params: { id: a.id, markets: a.markets },
      costUsd,
      summary: { itineraryId: a.id, result: (data.result ?? data) as Record<string, unknown> },
    });
    const pax = payingPax(body.pax);
    return { state, spentUsd: costUsd, output: { searchId: id, itineraryId: a.id, pax, result: explicitUsd(data.result ?? data, pax) } };
  },
});

// ---------------------------------------------------------------- compare_structures

export const compareStructures = defineTool({
  name: "compare_structures",
  description:
    "Compara un ida y vuelta contra combinar dos solo ida (a veces sale menos). La combinación son DOS TICKETS: mostrala siempre " +
    "junto al ida y vuelta, con el ahorro y los riesgos a la vista. Una estructura sellable:false es orientativa.",
  input: z
    .object({
      roundTripId: z.string().min(1).optional(),
      outboundIds: z.array(z.string().min(1)).max(50).default([]),
      inboundIds: z.array(z.string().min(1)).max(50).default([]),
      minSavingUsd: z.number().min(0).optional(),
    })
    .strict(),
  cost: { kind: "free" },
  readOnly: true,
  apiPath: "/api/flights/compare-structures",
  async run(a, ctx) {
    const offers = (ids: string[]) => ids.map((id) => offerOrThrow(ctx.state, id));
    const outbounds = offers(a.outboundIds);
    const inbounds = offers(a.inboundIds);
    const roundTrip = a.roundTripId ? offerOrThrow(ctx.state, a.roundTripId) : undefined;
    // Vendible = verificado como confirmado por su fuente reservable.
    const verifiedIds = [...outbounds, ...inbounds, ...(roundTrip ? [roundTrip] : [])]
      .filter((o) => o.bookable && (o.provenance?.confidence ?? o.confidence) === "confirmed")
      .map((o) => o.id);
    const body = {
      outbounds,
      inbounds,
      ...(roundTrip ? { roundTrip } : {}),
      ...(verifiedIds.length ? { verifiedIds } : {}),
      ...(a.minSavingUsd !== undefined ? { minSavingUsd: a.minSavingUsd } : {}),
    };
    const data = await ctx.api("/api/flights/compare-structures", body, ctx.signal);
    const pax = payingPax(ctx.trip.passengers);
    return { state: ctx.state, output: { pax, ...(explicitUsd(data, pax) as Record<string, unknown>) } };
  },
});

// ---------------------------------------------------------------- price_context

export const priceContext = defineTool({
  name: "price_context",
  description:
    "Ubica un precio en USD contra el histórico propio de la ruta (percentil, mediana, tendencia, sampleSize). Con `id` toma ruta, " +
    "fecha y precio de esa fila del dataset. Si source es 'none' no hay histórico: decilo, no estimes. Citá siempre sampleSize.",
  input: z
    .object({
      id: z.string().min(1).optional(),
      origin: iata.optional(),
      destination: iata.optional(),
      priceUsd: z.number().positive().optional(),
      departureDate: isoDate.optional(),
      lookbackDays: z.number().int().min(1).max(365).optional(),
      minPoints: z.number().int().min(1).max(100).optional(),
    })
    .strict()
    .refine((a) => a.id || (a.origin && a.destination && a.priceUsd), {
      message: "Pasá `id` de una fila, o origin + destination + priceUsd.",
    }),
  cost: { kind: "free" },
  readOnly: true,
  apiPath: "/api/flights/price-context",
  async run(a, ctx) {
    const row = a.id ? findRow(ctx.state, a.id) : undefined;
    if (a.id && !row) throw new ToolError("not_found", `No hay ninguna fila con id ${a.id}.`);
    const priceUsd = a.priceUsd ?? row?.priceUsd ?? null;
    if (priceUsd === null) throw new ToolError("not_found", `La fila ${a.id} no tiene precio en USD.`);
    const body = {
      origin: a.origin ?? row?.origin,
      destination: a.destination ?? row?.destination,
      priceUsd,
      ...(a.departureDate ?? row?.departureDate ? { departureDate: a.departureDate ?? row?.departureDate } : {}),
      ...(a.lookbackDays ? { lookbackDays: a.lookbackDays } : {}),
      ...(a.minPoints ? { minPoints: a.minPoints } : {}),
    };
    const data = (await ctx.api("/api/flights/price-context", body, ctx.signal)) as { context?: unknown };
    const pax = row ? searchPax(ctx.state.searches.find((s) => s.id === row.searchId), payingPax(ctx.trip.passengers)) : payingPax(ctx.trip.passengers);
    return {
      state: ctx.state,
      output: {
        ...(explicitUsd({ priceUsd }, pax) as Record<string, unknown>),
        pax,
        ...(row ? { itineraryId: row.id, priceSource: row.source } : {}),
        context: explicitUsd(data.context ?? data, pax),
      },
    };
  },
});

// ---------------------------------------------------------------- run_research

const runResearchInput = z
  .object({
    origins: z.array(iata).min(1).max(4),
    destinations: z.array(iata).min(1).max(8),
    startDate: isoDate,
    windowDays: z.number().int().min(1).max(60).optional(),
    nightsMin: z.number().int().min(1).max(60),
    nightsMax: z.number().int().min(1).max(60),
    adults: paxFields.adults,
    children: paxFields.children,
    budgetUsdMax: z.number().min(0).optional(),
    market: market.optional(),
    altMarkets: z.array(market).max(2).optional(),
  })
  .strict()
  .refine((a) => a.nightsMin <= a.nightsMax, { message: "nightsMin no puede ser mayor que nightsMax." });

const RESEARCH_MAX_IGNAV = DEFAULT_RESEARCH_BUDGET.maxCallsByProvider.ignav ?? 40;

/** Cota del research: ~K verificaciones por destino y mercado, con el tope de Ignav del research. */
export function estimateResearchUsd(a: { destinations: string[]; altMarkets?: string[] }): number {
  return round4(Math.min(RESEARCH_MAX_IGNAV, a.destinations.length * MONTH_TOP_K * (1 + (a.altMarkets?.length ?? 0))) * IGNAV_USD);
}

export const runResearch = defineTool({
  name: "run_research",
  description:
    "Compara varios destinos a lo ancho (modo mes, ladder de estrategias) y devuelve el campeón de cada uno en USD, SOLO con " +
    "precios confirmados (vendibles). Para 'adónde conviene ir'.",
  input: runResearchInput,
  cost: { kind: "paid", estimateUsd: estimateResearchUsd },
  readOnly: false,
  apiPath: "/api/quote/research",
  async run(a, ctx) {
    const pax = paxOf(ctx, a);
    const g = emptyGuard();
    checkIata(a.origins, "Origen", g);
    checkIata(a.destinations, "Destino", g);
    checkDates({ departureDate: a.startDate, windowDays: a.windowDays ?? 30 }, ctx.today, g);
    checkPax(pax, g);
    const warnings = throwIfGuard(g);
    const body = {
      intent: {
        route: { origins: a.origins, destinations: a.destinations },
        dateWindow: { start: a.startDate, windowDays: a.windowDays ?? 30 },
        nightsRange: { min: a.nightsMin, max: a.nightsMax },
        passengers: { adults: pax.adults, children: pax.children, infantsInSeat: 0, infantsOnLap: 0 },
        ...(a.budgetUsdMax !== undefined ? { preferences: { weights: undefined, constraints: { budgetUsdMax: a.budgetUsdMax } } } : {}),
      },
      ...(a.market ? { market: a.market } : {}),
      ...(a.altMarkets?.length ? { altMarkets: a.altMarkets } : {}),
    };
    const estimate = estimateResearchUsd(a);
    let data: {
      champions?: Array<{ destination: string; scored?: { candidate?: { id?: string; priceUsd?: number } }; display?: Record<string, unknown>; totalUsd?: number | null }>;
      byDestination?: Array<{ destination: string; ranking?: { consideredCount?: number }; bestOverallUsd?: number | null }>;
      budgetSpent?: { spendUsd?: number };
    };
    try {
      data = (await ctx.api("/api/quote/research", body, ctx.signal)) as typeof data;
    } catch (err) {
      const { state } = record(ctx, { tool: "run_research", params: body, costUsd: estimate, status: "error", error: String((err as Error).message) });
      throw Object.assign(err as Error, { state });
    }
    const costUsd = typeof data.budgetSpent?.spendUsd === "number" ? round4(data.budgetSpent.spendUsd) : estimate;
    const groupPax = payingPax(pax);
    const pp = (v: number | null | undefined) => (typeof v === "number" ? Math.round((v / groupPax) * 100) / 100 : null);
    // Vuelo y paquete (vuelo + hotel), cada uno en total del grupo y por persona.
    const champions = (data.champions ?? []).map((c) => ({
      destination: c.destination,
      offerId: c.scored?.candidate?.id ?? null,
      flightTotalUsd: c.scored?.candidate?.priceUsd ?? null,
      flightPerPersonUsd: pp(c.scored?.candidate?.priceUsd),
      packageTotalUsd: c.totalUsd ?? null,
      packagePerPersonUsd: pp(c.totalUsd),
      stops: c.display?.stops ?? null,
      durationMinutes: c.display?.durationMinutes ?? null,
      departureDate: c.display?.departureDate ?? null,
      returnDate: c.display?.returnDate ?? null,
      source: "bookable" as const,
    }));
    const byDestination = (data.byDestination ?? []).map((d) => ({
      destination: d.destination,
      options: d.ranking?.consideredCount ?? 0,
      fromTotalUsd: d.bestOverallUsd ?? null,
      fromPerPersonUsd: pp(d.bestOverallUsd),
    }));
    const { state, id } = record(ctx, { tool: "run_research", params: body, costUsd, summary: { champions, byDestination } });
    return { state, spentUsd: costUsd, warnings, output: { searchId: id, pax: groupPax, champions, byDestination, note: "Solo precios confirmados (vendibles)." } };
  },
});

export const providerTools = [searchFlights, exploreDates, verifyPrice, compareMarkets, compareStructures, priceContext, runResearch];
