/**
 * Tools que llaman a las rutas de la API (y por ellas a los proveedores). Arman el
 * MISMO body que la tool homónima del servidor MCP (`mcp-server/index.mjs`) y guardan
 * lo que vuelve como un registro de búsqueda con su dataset, su fuente y su costo.
 */

import { z } from "zod";
import type { FlightResult } from "@/lib/flights/types";
import { DEFAULT_RESEARCH_BUDGET } from "@/lib/quote/researchBudget";
import { MAX_MARKETS } from "@/lib/flights/compareMarkets";
import { buildSearchRecord, findOffer, findRow, searchStateReducer, type FlightRow, type GridCell, type NewSearch, type QuoteSearchState } from "../state";
import { compactRow, queryFlights } from "../query";
import { mergeCalendars } from "@/lib/flights/calendar";
import { shiftDate } from "@/lib/flights/cheapest";
import { applyVerification, type DiscoveryGrid, type VerifiedCell } from "@/lib/flights/discovery";
import { sourceLabel } from "../activity";
import { normalizeItinerary } from "@/lib/flights/itinerary";
import { searchApiCalendarMaxCalls } from "@/lib/flights/providers/searchapiCalendar";
import { explicitPrices, explicitRow, explicitUsd, payingPax, searchPax } from "../pricing";
import { checkDates, checkIata, checkPax, emptyGuard, type GuardResult } from "../guards";
import { pickDisplayResults } from "../workspaceView";
import { createPool } from "@/lib/concurrency";
import { cabinClass, iata, isoDate, market, paxFields } from "./schemas";
import { ToolError, defineTool, type ToolContext } from "./types";

/** US$ por llamada (los mismos números que el presupuesto del research). */
const COST = DEFAULT_RESEARCH_BUDGET.costPerCallUsd as Record<string, number>;
const IGNAV_USD = COST.ignav ?? 0.002;
/**
 * SearchApi: respaldo PAGO de Google Flights cuando el sidecar está bloqueado. Estimado
 * por búsqueda (plan de SearchApi; ajustar si cambia). No entra en el estimado previo
 * (casi nunca se usa), pero SÍ en lo gastado cuando respondió: así cuenta en el tope.
 */
export const SEARCHAPI_USD = COST.searchapi ?? 0.004;
/** Celdas que el modo mes verifica en Ignav si no se pide otra cosa. */
const DEFAULT_VERIFY_TOP = 5;

/**
 * Fuentes que el modelo puede pedir. ITA Matrix y Google Flights (sidecars locales,
 * gratis) son la BASE: referencia, no se vende. Ignav (pago) es la única reservable.
 */
export const SOURCE_PROVIDER = { ita: "itamx", google: "gflights", travelpayouts: "travelpayouts", kiwi: "kiwi", ignav: "ignav" } as const;
export type SourceKey = keyof typeof SOURCE_PROVIDER;
const sourceKey = z.enum(["ita", "google", "travelpayouts", "kiwi", "ignav"]);
export const DEFAULT_SOURCES: SourceKey[] = ["ita", "google"];
/** Combinaciones (fechas × aeropuertos) que se piden a ITA/Google en una búsqueda. */
export const REFERENCE_MAX_COMBOS = 60;
/**
 * Llamadas en paralelo POR FUENTE (cada una ≤ 4 combinaciones). Cola propia por fuente:
 * Google (segundos por búsqueda) termina el mes mientras ITA (~30 s cada una) sigue.
 */
export const REFERENCE_CONCURRENCY: Record<string, number> = { gflights: 4, itamx: 3, travelpayouts: 4, kiwi: 2 };
/** Combinaciones de Ignav por búsqueda (cada una es una llamada paga). */
const IGNAV_MAX_COMBOS = 60;
/** Ofertas que confirm_bookable confirma por llamada. */
const CONFIRM_MAX = 8;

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

function record(ctx: ToolContext, s: Omit<NewSearch, "id" | "at"> & { id?: string }): { state: QuoteSearchState; id: string } {
  const id = s.id ?? ctx.newId("s");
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

const isAbort = (err: unknown, signal?: AbortSignal) => signal?.aborted === true || (err as Error)?.name === "AbortError";

type SourceStats = { itineraries: number; minTotalUsd: number | null; minPerPersonUsd: number | null };

/** Por fuente: cuántos itinerarios trajo y el más barato (total del grupo y por persona, USD). */
export function bySourceOf(results: FlightResult[], pax: number): Record<string, SourceStats> {
  const out: Record<string, SourceStats> = {};
  for (const r of results) {
    const usd = r.provenance?.usd.amount ?? r.priceUsd ?? ((r.currency || "USD").toUpperCase() === "USD" ? r.price : null);
    const o = (out[r.provider] ??= { itineraries: 0, minTotalUsd: null, minPerPersonUsd: null });
    o.itineraries++;
    if (typeof usd === "number" && (o.minTotalUsd === null || usd < o.minTotalUsd)) {
      o.minTotalUsd = Math.round(usd * 100) / 100;
      o.minPerPersonUsd = Math.round((usd / Math.max(1, pax)) * 100) / 100;
    }
  }
  return out;
}

/**
 * Espera `work` hasta `deadline` (epoch ms). `done: false` = venció el plazo: la tool
 * devuelve lo que tenga y difiere el resto (`ctx.defer`). Sin plazo, espera todo.
 */
async function untilDeadline<T>(work: Promise<T>, deadline: number | undefined): Promise<{ done: true; value: T } | { done: false }> {
  if (deadline === undefined) return { done: true, value: await work };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([work.then((value) => ({ done: true as const, value })), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** ¿Respondió el respaldo pago de Google (SearchApi)? */
const usedSearchApi = (results: FlightResult[]) => results.some((r) => r.provider === "searchapi");

// ---------------------------------------------------------------- search_flights

const searchFlightsInput = z
  .object({
    origins: z.array(iata).min(1).max(4),
    destinations: z.array(iata).min(1).max(4),
    departureDate: isoDate.optional(),
    /** Por días: una búsqueda por fecha (solo ida, o ida y vuelta con `nights`). */
    departureDates: z.array(isoDate).min(1).max(60).optional(),
    returnDate: isoDate.optional(),
    /** Con departureDates: ida y vuelta, la vuelta es cada salida + nights. */
    nights: z.number().int().min(1).max(60).optional(),
    ...paxFields,
    cabinClass: cabinClass.optional(),
    maxStops: z.number().int().min(0).max(2).nullable().optional(),
    market: market.optional(),
    /** ita / google / travelpayouts / kiwi (referencia, gratis; default ita+google) e ignav (reservable, pago). */
    sources: z.array(sourceKey).min(1).max(5).optional(),
  })
  .strict()
  .refine((a) => a.departureDate || a.departureDates?.length, { message: "Falta departureDate o departureDates." })
  .refine((a) => !(a.returnDate && a.departureDates?.length), {
    message: "Con departureDates no va returnDate: para ida y vuelta por días pasá nights (la vuelta es cada salida + nights).",
  })
  .refine((a) => a.nights === undefined || (a.departureDates?.length && !a.returnDate), {
    message: "nights va solo con departureDates (sin returnDate).",
  });

type SearchFlightsArgs = z.output<typeof searchFlightsInput>;
type ComboArgs = Pick<SearchFlightsArgs, "origins" | "destinations" | "departureDates" | "sources">;

function combosOf(a: ComboArgs): number {
  return a.origins.length * a.destinations.length * Math.max(1, a.departureDates?.length ?? 1);
}

const sourcesOf = (a: Pick<SearchFlightsArgs, "sources">): SourceKey[] => [...new Set(a.sources ?? DEFAULT_SOURCES)];

/** Solo Ignav se paga por adelantado (ITA y Google son sidecars locales, gratis). */
export function estimateSearchUsd(a: ComboArgs): number {
  return sourcesOf(a).includes("ignav") ? round4(combosOf(a) * IGNAV_USD) : 0;
}

type ApiFlights = {
  results?: FlightResult[];
  combosRun?: number;
  combosFailed?: number;
  envelope?: { perProviderStatus?: Array<{ id: string; lastStatus: string | null; lastError: string | null; lastUsedAt: number | null }> };
};

/**
 * /api/flights no falla si una fuente falla (las agrega y sigue): el sobre dice qué
 * pasó. "off" = la fuente está apagada en la configuración (no está en el sobre).
 */
function sourceProblem(r: ApiFlights, provider: string, startedAt: number): { kind: "off" | "failed"; message: string } | null {
  const env = r.envelope?.perProviderStatus;
  if (!env) return null; // sin sobre (tests): no se puede saber más
  const st = env.find((x) => x.id === provider);
  if (!st) return { kind: "off", message: "apagada en la configuración" };
  if ((r.results ?? []).some((x) => x.provider === provider || (provider === "gflights" && x.provider === "searchapi"))) return null;
  const failed = st.lastStatus && !["ok", "empty"].includes(st.lastStatus) && (st.lastUsedAt ?? 0) >= startedAt - 1000;
  return failed ? { kind: "failed", message: st.lastError ?? st.lastStatus ?? "falló" } : null;
}

export const searchFlights = defineTool({
  name: "search_flights",
  description:
    "Detalle de vuelos de fechas puntuales. Por defecto ITA Matrix + Google Flights (referencia, gratis; hasta " +
    `${REFERENCE_MAX_COMBOS} combinaciones fecha × aeropuerto). departureDates busca cada día de una ventana: solo ida, o ida y ` +
    "vuelta con nights (vuelta = salida + nights; para analizar TODAS las salidas de un mes por escalas o duración). " +
    `sources con "ignav" agrega Ignav (reservable, pago): mejor usá ` +
    "confirm_bookable sobre las mejores. Guarda el DATASET completo y devuelve un resumen por fuente + top 5: analizalo con query_flights (gratis).",
  input: searchFlightsInput,
  cost: { kind: "paid", estimateUsd: (a: SearchFlightsArgs) => estimateSearchUsd(a) },
  readOnly: false,
  apiPath: "/api/flights",
  async run(a, ctx) {
    const pax = paxOf(ctx, a);
    const sources = sourcesOf(a);
    const refProviders: string[] = sources.filter((x) => x !== "ignav").map((x) => SOURCE_PROVIDER[x]);
    const withIgnav = sources.includes("ignav");
    const g = emptyGuard();
    checkIata(a.origins, "Origen", g);
    checkIata(a.destinations, "Destino", g);
    const dates = a.departureDates ? [...new Set(a.departureDates)].sort() : undefined;
    const departureDate = dates?.[0] ?? (a.departureDate as string);
    const returnOf = (d: string) => (a.nights !== undefined ? shiftDate(d, a.nights) : a.returnDate);
    checkDates({ departureDate, returnDate: dates && a.nights !== undefined ? returnOf(dates[dates.length - 1]) : a.returnDate, departureDates: dates }, ctx.today, g);
    checkPax(pax, g);
    const combos = combosOf(a);
    if (withIgnav && a.nights !== undefined) {
      g.errors.push("Ida y vuelta por días (nights) va solo con ITA/Google: confirmá las mejores en Ignav con confirm_bookable.");
    }
    if (withIgnav && combos > IGNAV_MAX_COMBOS) g.errors.push(`Son ${combos} combinaciones (aeropuertos × fechas); el tope de Ignav es ${IGNAV_MAX_COMBOS}.`);
    if (refProviders.length && combos > REFERENCE_MAX_COMBOS) {
      g.errors.push(
        `Son ${combos} combinaciones para ITA/Google; el tope es ${REFERENCE_MAX_COMBOS}. Elegí las fechas con price_calendar o explore_dates y buscá el detalle de las mejores.`,
      );
    }
    const warnings = throwIfGuard(g);

    const futureDates = (dates ?? [departureDate]).filter((d) => d >= ctx.today);
    const runDates = futureDates.length ? futureDates : [departureDate];
    const base = {
      origins: a.origins,
      destinations: a.destinations,
      ...(a.returnDate ? { returnDate: a.returnDate } : {}),
      ...(a.nights !== undefined ? { nights: a.nights } : {}),
      ...pax,
      cabinClass: a.cabinClass ?? "economy",
      ...(a.maxStops !== undefined ? { maxStops: a.maxStops } : {}),
      ...(a.market ? { market: a.market } : {}),
    };
    const body = {
      ...base,
      departureDate: runDates[0],
      ...(dates ? { departureDates: runDates } : {}),
      providers: [...refProviders, ...(withIgnav ? ["ignav"] : [])],
    };
    const estimate = estimateSearchUsd({ ...a, departureDates: dates ? runDates : undefined });
    const id = ctx.newId("s");
    const groupPax = payingPax(pax);

    const results: FlightResult[] = [];
    let combosRun = 0;
    let combosFailed = 0;
    let searchApiCalls = 0;
    const failed: string[] = [];
    const off = new Set<string>();
    // Lo parcial va a la pestaña mientras falten llamadas; lo último sale con el resultado
    // final (o, si la tool ya devolvió por su plazo, también: va directo a la pestaña).
    let pendingCalls = refProviders.length * runDates.length * a.origins.length + (withIgnav ? 1 : 0);
    const pendingBy = new Map<string, number>(refProviders.map((p) => [p, runDates.length * a.origins.length]));
    let returned = false;
    const show = () => {
      pendingCalls--;
      if ((returned || pendingCalls > 0) && results.length) {
        ctx.onDisplay?.({ kind: "flights", searchId: id, tool: "search_flights", params: body, results: pickDisplayResults(results), total: results.length });
      }
    };

    // Referencia: una llamada por (fuente, fecha, origen) — ≤ 4 combinaciones, así
    // /api/flights no recorta las fuentes de referencia — con una cola por fuente. Cada
    // una que vuelve ya se ve en la pestaña Vuelos.
    const runReference = async () => {
      const pools = new Map(refProviders.map((p) => [p, createPool(REFERENCE_CONCURRENCY[p] ?? 3)]));
      // `nights` es del copiloto: a /api/flights va la vuelta de cada salida.
      const { nights: _nights, ...callBase } = base as typeof base & { nights?: number };
      const chunks = refProviders.flatMap((p) =>
        runDates.flatMap((d) => a.origins.map((o) => ({ provider: p, call: { ...callBase, origins: [o], departureDate: d, ...(returnOf(d) ? { returnDate: returnOf(d) } : {}) } }))),
      );
      await Promise.all(
        chunks.map(({ provider, call: c }) =>
          (pools.get(provider) as ReturnType<typeof createPool>)(
            async () => {
              try {
                const startedAt = Date.now();
                const r = (await ctx.api("/api/flights", { ...c, providers: [provider] }, ctx.signal)) as ApiFlights;
                const problem = sourceProblem(r, provider, startedAt);
                if (problem?.kind === "off") off.add(provider);
                else if (problem) failed.push(`${provider} ${c.origins[0]} ${c.departureDate} (${problem.message.slice(0, 80)})`);
                results.push(...(r.results ?? []));
                combosRun += r.combosRun ?? 0;
                combosFailed += r.combosFailed ?? 0;
                if (usedSearchApi(r.results ?? [])) searchApiCalls++;
                pendingBy.set(provider, (pendingBy.get(provider) ?? 1) - 1);
                show();
              } catch (err) {
                if (isAbort(err, ctx.signal)) throw err;
                combosFailed += a.destinations.length;
                failed.push(`${provider} ${c.origins[0]} ${c.departureDate}`);
                pendingBy.set(provider, (pendingBy.get(provider) ?? 1) - 1);
                show();
              }
            },
            { signal: ctx.signal },
          ),
        ),
      );
    };
    // Ignav (solo si se pidió): una llamada con todas las combinaciones.
    const runIgnav = async () => {
      if (!withIgnav) return;
      const r = (await ctx.api(
        "/api/flights",
        { ...base, departureDate: body.departureDate, ...(dates ? { departureDates: runDates } : {}), providers: ["ignav"] },
        ctx.signal,
      )) as ApiFlights;
      results.push(...(r.results ?? []));
      combosRun += r.combosRun ?? 0;
      combosFailed += r.combosFailed ?? 0;
      show();
    };

    const work = Promise.allSettled([runReference(), runIgnav()]);
    const raced = await untilDeadline(work, ctx.deadline);
    // Venció el plazo: se devuelve lo que llegó; lo que falta sigue y va a la pestaña.
    const partial = !raced.done;
    const waiting = [...pendingBy.entries()].filter(([, n]) => n > 0);
    const before = results.length;
    if (partial) {
      returned = true;
      ctx.defer?.(work, () => `llegaron ${results.length - before} itinerarios más (${waiting.map(([p]) => sourceLabel(p)).join(", ")}); están en la pestaña Vuelos`);
    }
    const [refRun, ignavRun] = raced.done ? raced.value : ([{ status: "fulfilled", value: undefined }, { status: "fulfilled", value: undefined }] as const);
    const refError = refRun.status === "rejected" ? (refRun.reason as Error) : null;
    const ignavError = ignavRun.status === "rejected" ? (ignavRun.reason as Error) : null;
    const costOf = () => round4(estimate + searchApiCalls * SEARCHAPI_USD);
    const aborted = [refError, ignavError].find((e) => e && isAbort(e, ctx.signal));
    if (partial && !results.length) {
      const { state } = record(ctx, { id, tool: "search_flights", params: body, costUsd: costOf(), status: "error", error: "timeout" });
      throw Object.assign(new ToolError("timeout", `ITA/Google todavía no respondieron (${waiting.map(([p, n]) => `${sourceLabel(p)}: faltan ${n}`).join(", ")}). Lo que llegue va a la pestaña Vuelos.`), { state });
    }
    if (aborted || refError || (!results.length && (ignavError || failed.length))) {
      // Lo que falló igual pudo haber gastado: se registra con el costo estimado.
      const err = aborted ?? refError ?? ignavError ?? new ToolError("provider_error", `ITA/Google no respondieron (${failed.slice(0, 6).join(", ")}).`);
      const { state } = record(ctx, { id, tool: "search_flights", params: body, costUsd: costOf(), status: "error", error: String(err.message) });
      throw Object.assign(err, { state });
    }
    if (ignavError) warnings.push(`Ignav falló (${ignavError.message}): hay solo precios de referencia.`);
    for (const p of off) warnings.push(`${p === "itamx" ? "ITA Matrix" : "Google Flights"} está apagado en la configuración: no aportó precios.`);
    if (failed.length) warnings.push(`No respondieron ${failed.length} búsqueda(s) de referencia: ${failed.slice(0, 6).join(", ")}.`);
    if (searchApiCalls) warnings.push(`Google respondió por el respaldo pago (SearchApi) en ${searchApiCalls} búsqueda(s).`);
    if (partial) {
      warnings.push(
        `Devolví lo que llegó a tiempo: ${waiting.map(([p, n]) => `${sourceLabel(p)} sigue (faltan ${n} búsquedas)`).join("; ")}. ` +
          "Lo que llegue después se suma a la pestaña Vuelos; decile a la vendedora que el análisis es parcial.",
      );
    }
    const snapshot = [...results];
    const costUsd = costOf();
    const bySource = bySourceOf(snapshot, groupPax);
    const { state } = record(ctx, {
      id,
      tool: "search_flights",
      params: body,
      costUsd,
      results: snapshot,
      summary: { combosRun, combosFailed, bySource, ...(searchApiCalls ? { searchApiCalls } : {}), ...(partial ? { partial: true, pending: waiting.map(([p, n]) => ({ provider: p, searches: n })) } : {}) },
    });
    const rec = state.searches[state.searches.length - 1];
    const q = queryFlights(rec.rows, { limit: 5 });
    return {
      state,
      spentUsd: costUsd,
      warnings,
      display: { kind: "flights", searchId: id, tool: "search_flights", params: body, results: pickDisplayResults(snapshot), total: snapshot.length },
      output: {
        searchId: id,
        ...(partial ? { partial: true, stillLoading: waiting.map(([p]) => sourceLabel(p)) } : {}),
        itineraries: rec.rows.length,
        dates: runDates.length,
        sources: rec.sources,
        bySource,
        combosFailed,
        truncated: rec.truncated,
        pax: groupPax,
        prices: explicitPrices(q.prices, groupPax),
        top: q.top.map((r) => explicitRow(r, groupPax)),
        hint: withIgnav
          ? "Analizá el dataset con query_flights (searchIds: [searchId]); no vuelvas a buscar para filtrar u ordenar."
          : "Son precios de REFERENCIA (ITA/Google): analizalos con query_flights y confirmá las mejores 3-8 con confirm_bookable antes de recomendarlas como vendibles.",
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
    /** Celdas más baratas a verificar en Ignav (pago). 0 = solo referencia. */
    verifyTop: z.number().int().min(0).max(8).optional(),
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

const verifyTopOf = (a: { verifyTop?: number }) => a.verifyTop ?? DEFAULT_VERIFY_TOP;

/** Rastro de fuentes de una grilla o un calendario, para el modelo y la actividad. */
type AttemptLike = { id: string; status: string; ms?: number | null; cells?: number; days?: number; via?: string; message?: string };
const attemptsOf = (v: unknown): AttemptLike[] => (Array.isArray(v) ? (v as AttemptLike[]) : []);

/**
 * La grilla de discovery. Con streaming (`ctx.apiEvents`) se pinta de a partes: la
 * referencia de la fuente rápida, la otra, cada celda verificada. Al vencer el plazo
 * devuelve la última grilla que llegó (`onPartial`) y el resto sigue a la pestaña.
 */
async function exploreGrid<T extends Record<string, unknown>>(ctx: ToolContext, body: Record<string, unknown>, searchId: string, onPartial: () => void): Promise<T> {
  if (!ctx.apiEvents) return (await ctx.api("/api/flights/discovery", body, ctx.signal)) as T;
  let latest: T | null = null;
  let returned = false;
  let failure: Error | null = null;
  const show = (g: T) => ctx.onDisplay?.({ kind: "grid", searchId, tool: "explore_dates", params: body, grid: g, ...(returned ? {} : { partial: true }) });
  const work = ctx.apiEvents("/api/flights/discovery", body, ctx.signal, (event, payload) => {
    if (event === "grid" || event === "result") {
      latest = payload as T;
      if (event === "grid" || returned) show(latest);
    } else if (event === "cell" && latest) {
      latest = applyVerification(latest as unknown as DiscoveryGrid, [payload as VerifiedCell]) as unknown as T;
      show(latest);
    } else if (event === "error") {
      failure = new ToolError("provider_error", String((payload as { error?: { message?: string } })?.error?.message ?? "La grilla falló."));
    }
  });
  const raced = await untilDeadline(work, ctx.deadline);
  if (!raced.done) {
    returned = true;
    ctx.defer?.(work, () => "la grilla terminó de cargar (ITA y la verificación en Ignav): está completa en la pestaña Fechas");
    if (!latest) throw new ToolError("timeout", "La grilla de ITA/Google todavía no llegó: se completa en la pestaña Fechas cuando termine.");
    onPartial();
    return latest;
  }
  if (failure) throw failure;
  if (!latest) throw new ToolError("provider_error", "La grilla no devolvió datos.");
  return latest;
}

export const exploreDates = defineTool({
  name: "explore_dates",
  description:
    "Grilla salida × noches de una ventana (ida y vuelta, fechas flexibles), con los calendarios de ITA Matrix y Google Flights " +
    "en paralelo (referencia, gratis): precio mínimo ESTIMADO por celda. Verifica en Ignav (pago) las verifyTop celdas más baratas " +
    `(default ${DEFAULT_VERIFY_TOP}; 0 = ninguna). Para elegir fechas; el detalle de vuelos de una celda sale de search_flights.`,
  input: exploreDatesInput,
  cost: { kind: "paid", estimateUsd: (a: { verifyTop?: number }) => round4(verifyTopOf(a) * IGNAV_USD) },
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
    const verifyTop = verifyTopOf(a);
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
      // Solo referencia (ITA + Google): sin el fan-out pago de Ignav como respaldo.
      referenceOnly: true,
      verifyTopK: verifyTop,
    };
    const estimate = round4(verifyTop * IGNAV_USD);
    const id = ctx.newId("s");
    type GridData = { cells?: DiscoveryCellLike[]; cheapest?: unknown; bestValue?: unknown; cheapestSellable?: unknown; source?: string; priceBasis?: string; attempts?: unknown };
    let data: GridData;
    let partial = false;
    try {
      data = await exploreGrid(ctx, body, id, () => {
        partial = true;
      });
    } catch (err) {
      const { state } = record(ctx, { id, tool: "explore_dates", params: body, costUsd: estimate, status: "error", error: String((err as Error).message) });
      throw Object.assign(err as Error, { state });
    }
    const attempts = attemptsOf(data.attempts);
    if (partial) warnings.push("La grilla sigue cargando (ITA o la verificación en Ignav): devolví lo que llegó; se completa sola en la pestaña Fechas.");
    // El calendario de Google por el respaldo pago (SearchApi) también cuenta.
    const searchApiCalls = attempts.some((x) => x.via === "searchapi") ? searchApiCalendarMaxCalls() : 0;
    const costUsd = round4(estimate + searchApiCalls * SEARCHAPI_USD);
    if (searchApiCalls) warnings.push(`El calendario de Google vino del respaldo pago (SearchApi): hasta ${searchApiCalls} llamadas.`);
    for (const x of attempts) if (x.status !== "ok") warnings.push(`${x.id}: ${x.message ?? x.status}`);
    if (data.attempts && !attempts.length) warnings.push("Ni ITA Matrix ni Google Flights están habilitados para la grilla.");
    const grid = gridCellsOf(data.cells ?? []);
    const summary = {
      source: data.source,
      priceBasis: data.priceBasis ?? "reference",
      cheapestReference: data.cheapest ?? null,
      cheapestBookable: data.cheapestSellable ?? null,
      bestValue: data.bestValue ?? null,
      attempts: attempts.map((x) => ({ id: x.id, status: x.status, ms: x.ms ?? null, cells: x.cells ?? null })),
      ...(searchApiCalls ? { searchApiCalls } : {}),
      ...(partial ? { partial: true } : {}),
    };
    const { state } = record(ctx, { id, tool: "explore_dates", params: body, costUsd, grid, summary });
    return {
      state,
      spentUsd: costUsd,
      warnings,
      display: { kind: "grid", searchId: id, tool: "explore_dates", params: body, grid: data as Record<string, unknown>, ...(partial ? { partial: true } : {}) },
      output: {
        searchId: id,
        pax: payingPax(pax),
        ...(explicitUsd(summary, payingPax(pax)) as typeof summary),
        cellsWithPrice: grid.filter((c) => c.source === "reference" && c.priceUsd !== null).length,
        verifiedCells: grid.filter((c) => c.source === "bookable").length,
        totalCells: data.cells?.length ?? 0,
        note: "El mínimo de referencia (ITA/Google) es ESTIMADO, no vendible; los verificados en Ignav van aparte. Precios: total del grupo (totalUsd) y por persona (perPersonUsd).",
        next:
          "Esta grilla ordena SOLO por precio. Si el pedido también pide escalas, duración u horarios, el detalle va con search_flights " +
          "departureDates = TODAS las salidas de la ventana + nights, no las más baratas de acá.",
      },
    };
  },
});

// ---------------------------------------------------------------- price_calendar

const priceCalendarInput = z
  .object({
    origin: iata,
    destination: iata,
    startDate: isoDate,
    /** Días de salida desde startDate. */
    days: z.number().int().min(7).max(60).optional(),
    /** Ida y vuelta con estadía fija: la vuelta se mueve con la salida. Sin esto, solo ida. */
    nights: z.number().int().min(1).max(60).optional(),
    ...paxFields,
    cabinClass: cabinClass.optional(),
    market: market.optional(),
    sources: z.array(z.enum(["ita", "google", "travelpayouts"])).min(1).max(3).optional(),
  })
  .strict();

type CalendarDayLike = { date: string; price: number | null; currency: string | null; references?: Record<string, number>; source?: string };
type CalendarLike = { days?: CalendarDayLike[]; cheapestDate?: string | null; cheapestPrice?: number | null; attempts?: unknown; source?: string };

const isoPlus = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Une los calendarios de cada fuente (ya en USD) por día: el más bajo y el de cada una. */
function mergeSourceCalendars(parts: Array<{ id: string; cal: CalendarLike }>, startDate: string, days: number) {
  return mergeCalendars(
    parts.map((p) => ({
      id: p.id,
      cal: {
        days: (p.cal.days ?? []).map((d, offset) => ({ ...d, offset, result: (d as { result?: FlightResult | null }).result ?? null, empty: d.price === null })),
        cheapestDate: p.cal.cheapestDate ?? null,
        cheapestPrice: p.cal.cheapestPrice ?? null,
        currency: "USD",
        baseDate: startDate,
      },
    })),
    startDate,
    days,
    (price, currency) => ((currency ?? "USD").toUpperCase() === "USD" ? price : null),
  );
}

export const priceCalendar = defineTool({
  name: "price_calendar",
  description:
    "Calendario de precios día por día (solo ida, o ida y vuelta con estadía fija `nights`) de ITA Matrix y Google Flights " +
    "en paralelo: referencia, GRATIS, precio ESTIMADO por día con el de cada fuente. Para elegir fechas antes del detalle " +
    "(search_flights en las 2-6 mejores) y de confirmar en Ignav (confirm_bookable).",
  input: priceCalendarInput,
  cost: { kind: "free" },
  readOnly: false,
  apiPath: "/api/flights/calendar",
  async run(a, ctx) {
    const pax = paxOf(ctx, a);
    const days = a.days ?? 30;
    const g = emptyGuard();
    checkIata([a.origin], "Origen", g);
    checkIata([a.destination], "Destino", g);
    checkDates({ departureDate: a.startDate, windowDays: days }, ctx.today, g);
    checkPax(pax, g);
    const warnings = throwIfGuard(g);
    const sources = [...new Set<"ita" | "google" | "travelpayouts">(a.sources ?? ["ita", "google"])].map((x) => SOURCE_PROVIDER[x]);
    const body = {
      origin: a.origin,
      destination: a.destination,
      departureDate: a.startDate,
      ...(a.nights ? { returnDate: isoPlus(a.startDate, a.nights) } : {}),
      days,
      ...pax,
      cabinClass: a.cabinClass ?? "economy",
      ...(a.market ? { market: a.market } : {}),
      referenceOnly: true,
      sources,
    };
    const id = ctx.newId("s");
    const parts: Array<{ id: string; cal: CalendarLike }> = [];
    const attempts: AttemptLike[] = [];
    // Cada fuente por separado: la rápida (Google, segundos) ya se ve mientras ITA sigue.
    let returned = false;
    const work = Promise.all(
      sources.map(async (src) => {
        const started = Date.now();
        try {
          const cal = (await ctx.api("/api/flights/calendar", { ...body, sources: [src] }, ctx.signal)) as CalendarLike;
          const got = attemptsOf(cal.attempts).find((x) => x.id === src);
          attempts.push(got ?? { id: src, status: "ok", ms: Date.now() - started });
          if ((cal.days ?? []).some((d) => d.price !== null)) {
            parts.push({ id: src, cal });
            // La primera fuente ya se ve; la última sale con el resultado (o, tarde, directo a la pestaña).
            if (returned || parts.length + attempts.filter((x) => x.status !== "ok").length < sources.length) {
              ctx.onDisplay?.({ kind: "calendar", searchId: id, tool: "price_calendar", params: body, calendar: mergeSourceCalendars(parts, a.startDate, days) as unknown as Record<string, unknown> });
            }
          }
        } catch (err) {
          if (isAbort(err, ctx.signal)) throw err;
          attempts.push({ id: src, status: "failed", ms: Date.now() - started, message: (err as Error).message });
        }
      }),
    );
    const raced = await untilDeadline(work, ctx.deadline);
    const waiting = sources.filter((src) => !attempts.some((x) => x.id === src));
    if (!raced.done) {
      returned = true;
      const n = parts.length;
      ctx.defer?.(work, () => (parts.length > n ? `llegó ${waiting.map(sourceLabel).join(", ")}: el calendario está completo en la pestaña Fechas` : `${waiting.map(sourceLabel).join(", ")} terminó sin precios nuevos`));
      for (const src of waiting) attempts.push({ id: src, status: "timeout", ms: null, message: "sigue cargando: se completa en la pestaña Fechas" });
    }
    for (const x of attempts) if (x.status !== "ok") warnings.push(`${x.id}: ${x.message ?? x.status}`);
    if (!parts.length) {
      const { state } = record(ctx, { id, tool: "price_calendar", params: body, costUsd: 0, status: "error", error: "ITA y Google no trajeron precios para esas fechas." });
      throw Object.assign(
        new ToolError(raced.done ? "provider_error" : "timeout", `ITA y Google no trajeron precios todavía (${attempts.map((x) => `${x.id}: ${x.message ?? x.status}`).join("; ")}).`),
        { state },
      );
    }
    const cal = mergeSourceCalendars([...parts], a.startDate, days);
    const groupPax = payingPax(pax);
    const grid: GridCell[] = cal.days.map((d) => ({
      departureDate: d.date,
      returnDate: a.nights ? isoPlus(d.date, a.nights) : "",
      nights: a.nights ?? 0,
      priceUsd: d.price,
      source: "reference",
    }));
    const best = cal.days
      .filter((d) => d.price !== null)
      .sort((x, y) => (x.price as number) - (y.price as number))
      .slice(0, 8)
      .map((d) => ({ date: d.date, ...(explicitUsd({ priceUsd: d.price }, groupPax) as Record<string, unknown>), bySource: d.references ?? {} }));
    const summary = {
      cheapestDate: cal.cheapestDate,
      cheapestUsd: cal.cheapestPrice,
      daysWithPrice: cal.days.filter((d) => d.price !== null).length,
      attempts: attempts.map((x) => ({ id: x.id, status: x.status, ms: x.ms ?? null, days: x.days ?? null })),
    };
    const { state } = record(ctx, { id, tool: "price_calendar", params: body, costUsd: 0, grid, summary });
    return {
      state,
      spentUsd: 0,
      warnings,
      display: { kind: "calendar", searchId: id, tool: "price_calendar", params: body, calendar: cal as unknown as Record<string, unknown> },
      output: {
        searchId: id,
        pax: groupPax,
        days,
        daysWithPrice: summary.daysWithPrice,
        sources: attempts.map((x) => {
          const days = (parts.find((p) => p.id === x.id)?.cal.days ?? []).filter((d) => d.price !== null);
          return { id: x.id, status: x.status, daysWithPrice: days.length, cheapestTotalUsd: days.length ? Math.min(...days.map((d) => d.price as number)) : null };
        }),
        bestDates: best,
        note: "Precios de REFERENCIA estimados (ITA/Google), total del grupo y por persona. Para el detalle buscá search_flights en las mejores fechas; para vender, confirm_bookable.",
      },
    };
  },
});

// ---------------------------------------------------------------- confirm_bookable

const confirmInput = z.object({ ids: z.array(z.string().min(1)).min(1).max(CONFIRM_MAX), market: market.optional() }).strict();

/** El hash del itinerario de una fila (las viejas no lo traían: se recalcula de la oferta). */
function hashOf(state: QuoteSearchState, row: FlightRow): string {
  if (row.itineraryHash) return row.itineraryHash;
  const offer = findOffer(state, row.id);
  return offer ? normalizeItinerary(offer).itineraryHash : "";
}

export const confirmBookable = defineTool({
  name: "confirm_bookable",
  description:
    `Confirma en Ignav (reservable, pago: una búsqueda por ruta y fecha) hasta ${CONFIRM_MAX} opciones del dataset, típicamente las ` +
    "mejores de ITA/Google. Por cada id: confirmed (el mismo vuelo es vendible, con los dos precios) o not_found (con la tarifa " +
    "reservable más barata de ese día). Nunca presentes una referencia como vendible sin esto.",
  input: confirmInput,
  cost: { kind: "paid", estimateUsd: (a: { ids: string[] }) => round4(new Set(a.ids).size * IGNAV_USD) },
  readOnly: false,
  apiPath: "/api/flights",
  async run(a, ctx) {
    const ids = [...new Set(a.ids)];
    const rows = ids.map((x) => findRow(ctx.state, x));
    const missing = ids.filter((_, i) => !rows[i]);
    if (missing.length) throw new ToolError("not_found", `No hay ninguna opción con id ${missing.join(", ")} en las búsquedas de esta cotización.`);
    const found = rows as FlightRow[];
    // Una búsqueda de Ignav por ruta + fechas (varias opciones del mismo día comparten la llamada).
    const groups = new Map<string, { row: FlightRow; params: Record<string, unknown> }>();
    for (const r of found) {
      const key = `${r.origin}|${r.destination}|${r.departureDate}|${r.returnDate ?? ""}`;
      if (groups.has(key)) continue;
      const sp = ctx.state.searches.find((s) => s.id === r.searchId)?.params ?? {};
      const pax = paxOf(ctx, sp as Record<string, number>);
      groups.set(key, {
        row: r,
        params: {
          origins: [r.origin],
          destinations: [r.destination],
          departureDate: r.departureDate,
          ...(r.returnDate ? { returnDate: r.returnDate } : {}),
          ...pax,
          cabinClass: typeof sp.cabinClass === "string" ? sp.cabinClass : "economy",
          ...(a.market ?? sp.market ? { market: a.market ?? sp.market } : {}),
          providers: ["ignav"],
        },
      });
    }
    const id = ctx.newId("s");
    const costUsd = round4(groups.size * IGNAV_USD);
    const body = { ids, searches: [...groups.values()].map((x) => x.params) };
    const results: FlightResult[] = [];
    const failedKeys: string[] = [];
    const settled = await Promise.allSettled(
      [...groups.entries()].map(async ([key, gr]) => {
        try {
          const r = (await ctx.api("/api/flights", gr.params, ctx.signal)) as ApiFlights;
          results.push(...(r.results ?? []));
        } catch (err) {
          if (isAbort(err, ctx.signal)) throw err;
          failedKeys.push(key);
        }
      }),
    );
    const abort = settled.find((x) => x.status === "rejected");
    if (abort || (!results.length && failedKeys.length === groups.size)) {
      const err = abort?.status === "rejected" ? (abort.reason as Error) : new ToolError("provider_error", "Ignav no respondió.");
      const { state } = record(ctx, { id, tool: "confirm_bookable", params: body, costUsd, status: "error", error: String(err.message) });
      throw Object.assign(err, { state });
    }
    const draft = buildSearchRecord({ id, tool: "confirm_bookable", params: body, at: ctx.now, costUsd, results });
    const groupPax = (r: FlightRow) => searchPax(ctx.state.searches.find((s) => s.id === r.searchId), payingPax(ctx.trip.passengers));
    const matches = found.map((r) => {
      const key = `${r.origin}|${r.destination}|${r.departureDate}|${r.returnDate ?? ""}`;
      const pax = groupPax(r);
      if (failedKeys.includes(key)) return { id: r.id, status: "unverifiable" as const, reason: "Ignav no respondió para esa fecha", pax };
      const h = hashOf(ctx.state, r);
      const same = draft.rows.filter((x) => h && x.itineraryHash === h).sort((x, y) => (x.priceUsd ?? Infinity) - (y.priceUsd ?? Infinity))[0];
      const sameDay = draft.rows.filter((x) => x.departureDate === r.departureDate && x.origin === r.origin && x.destination === r.destination);
      const cheapest = sameDay.sort((x, y) => (x.priceUsd ?? Infinity) - (y.priceUsd ?? Infinity))[0];
      if (same) {
        return {
          id: r.id,
          status: "confirmed" as const,
          bookableId: same.id,
          referenceSource: r.source === "reference" ? r.provider : null,
          pax,
          ...(explicitUsd({ referenceUsd: r.source === "reference" ? r.priceUsd : null, bookableUsd: same.priceUsd }, pax) as Record<string, unknown>),
          deltaUsd: r.priceUsd !== null && same.priceUsd !== null ? Math.round((same.priceUsd - r.priceUsd) * 100) / 100 : null,
        };
      }
      return {
        id: r.id,
        status: "not_found" as const,
        reason: "Ignav no tiene ese mismo vuelo",
        pax,
        ...(cheapest ? { cheapestBookableThatDay: explicitRow(compactRow(cheapest), pax) } : {}),
      };
    });
    const { state } = record(ctx, { id, tool: "confirm_bookable", params: body, costUsd, results, summary: { matches } });
    return {
      state,
      spentUsd: costUsd,
      warnings: failedKeys.length ? [`Ignav no respondió para ${failedKeys.length} fecha(s).`] : [],
      display: { kind: "flights", searchId: id, tool: "confirm_bookable", params: body, results: pickDisplayResults(results), total: results.length },
      output: {
        searchId: id,
        matches,
        confirmed: matches.filter((m) => m.status === "confirmed").length,
        note: "bookableTotalUsd es la tarifa RESERVABLE (Ignav); referenceTotalUsd, la de referencia (ITA/Google). Citá siempre cuál es cuál.",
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
/** Celdas que el research verifica por destino y mercado (MONTH_TOP_K de discovery). */
const RESEARCH_TOP_K = 8;

/** Cota del research: ~K verificaciones por destino y mercado, con el tope de Ignav del research. */
export function estimateResearchUsd(a: { destinations: string[]; altMarkets?: string[] }): number {
  return round4(Math.min(RESEARCH_MAX_IGNAV, a.destinations.length * RESEARCH_TOP_K * (1 + (a.altMarkets?.length ?? 0))) * IGNAV_USD);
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

export const providerTools = [searchFlights, priceCalendar, exploreDates, confirmBookable, verifyPrice, compareMarkets, compareStructures, priceContext, runResearch];
