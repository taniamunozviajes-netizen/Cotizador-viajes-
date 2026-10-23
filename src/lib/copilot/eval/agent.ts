/**
 * Runner del banco para la capa "agent" (Fase 3): corre un escenario contra el
 * orquestador real con proveedores FALSOS (sin red ni gasto) y un modelo inyectado:
 *  - en CI, un modelo GRABADO (`scriptedModel`): respuestas escritas a mano por caso;
 *  - en `scripts/eval-models.ts`, un modelo real de OpenRouter.
 * El mismo `check` decide si el caso pasa en los dos casos: mira tool calls, cambios
 * pendientes, preguntas, gasto, abortos y el estado final, no la redacción.
 */

import type { QuoteIntent } from "@/lib/quote/session";
import type { FlightResult, FlightSearchParams } from "@/lib/flights/types";
import { buildSearchRecord, searchStateReducer, type QuoteSearchState } from "../state";
import { ToolError, type ApiCaller, type ApiPath } from "../tools/types";
import type { ChatMessage, ChatModel, ChatResponse } from "../agent/model";
import {
  AgentAbortedError,
  runAgentTurn,
  type AgentEvent,
  type AgentTurnResult,
  type PendingChange,
  type QuoteOptionInput,
  type TripFill,
} from "../agent/orchestrator";
import type { HistoryMessage } from "../agent/prompt";
import { fakeReferenceResults, fakeResults } from "./fixtures";

// ---------------------------------------------------------------- API falsa

export interface FakeApiOptions {
  /** Qué devuelve /api/flights. */
  flights?: "ok" | "empty" | "error";
  /** /api/flights/verify. */
  verify?: "ok" | "error";
  /** Las búsquedas de vuelos no terminan hasta que se aborta la señal (caso "Detener"). */
  slowFlights?: boolean;
  /** ITA Matrix caído (sidecar apagado): sus búsquedas y su calendario fallan. */
  itaDown?: boolean;
  /** ITA Matrix lento: sus búsquedas y su calendario tardan esto (ms). */
  itaSlowMs?: number;
}

export interface ApiCallLog {
  path: ApiPath;
  body: Record<string, unknown>;
  /** La llamada arrancó después de "Detener". */
  afterAbort: boolean;
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export function fakeApi(opts: FakeApiOptions, isAborted: () => boolean = () => false) {
  const calls: ApiCallLog[] = [];
  const api: ApiCaller = async (path, raw, signal) => {
    const body = (raw ?? {}) as Record<string, unknown>;
    calls.push({ path, body, afterAbort: isAborted() });
    if (signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    const onlyIta = ((body.providers ?? body.sources) as string[] | undefined)?.every((p) => p === "itamx");
    if (opts.itaSlowMs && onlyIta) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.itaSlowMs);
        signal?.addEventListener("abort", () => (clearTimeout(t), reject(Object.assign(new Error("aborted"), { name: "AbortError" }))), { once: true });
      });
    }
    switch (path) {
      case "/api/flights": {
        if (opts.slowFlights) {
          await new Promise((_, reject) => {
            if (signal?.aborted) reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
          });
        }
        if (opts.flights === "error") throw new ToolError("provider_error", "HTTP 500 en /api/flights");
        const origins = (body.origins as string[]) ?? [];
        const destinations = (body.destinations as string[]) ?? [];
        const dates = (body.departureDates as string[] | undefined) ?? [body.departureDate as string];
        const combos = origins.length * destinations.length * dates.length;
        // Sin `providers`, la ruta corre las reservables (como antes): Ignav.
        const providers = ((body.providers as string[] | undefined) ?? ["ignav"]).filter((p) => !(opts.itaDown && p === "itamx"));
        if (opts.itaDown && (body.providers as string[] | undefined)?.every((p) => p === "itamx")) throw new ToolError("provider_error", "itamx: sidecar apagado");
        if (opts.flights === "empty") return { results: [], combosRun: combos, combosFailed: 0, capped: false };
        const results: FlightResult[] = [];
        for (const origin of origins)
          for (const destination of destinations)
            for (const departureDate of dates) {
              const p = { origin, destination, departureDate, ...(typeof body.returnDate === "string" ? { returnDate: body.returnDate } : {}) } as FlightSearchParams;
              for (const provider of providers) {
                if (provider === "ignav") results.push(...fakeResults(p));
                else if (provider === "itamx" || provider === "gflights") results.push(...fakeReferenceResults(p, provider));
              }
            }
        return { results, combosRun: combos, combosFailed: 0, capped: false };
      }
      case "/api/flights/calendar": {
        const sources = (body.sources as string[] | undefined) ?? ["gflights", "itamx"];
        const start = body.departureDate as string;
        const n = Number(body.days ?? 30);
        if (opts.itaDown && sources.length === 1 && sources[0] === "itamx") throw new ToolError("provider_error", "itamx: sidecar apagado");
        const days = Array.from({ length: n }, (_, i) => {
          const date = addDays(start, i);
          const prices = sources
            .filter((s) => !(opts.itaDown && s === "itamx"))
            .flatMap((s) => fakeReferenceResults({ origin: body.origin, destination: body.destination, departureDate: date } as FlightSearchParams, s as "itamx" | "gflights").map((r) => r.price));
          const price = prices.length ? Math.min(...prices) : null;
          return { date, offset: i, price, currency: price === null ? null : "USD", result: null, empty: price === null };
        });
        const cheapest = days.filter((d) => d.price !== null).sort((a, b) => (a.price as number) - (b.price as number))[0];
        return {
          days,
          cheapestDate: cheapest?.date ?? null,
          cheapestPrice: cheapest?.price ?? null,
          currency: "USD",
          baseDate: start,
          attempts: sources.map((id) => ({ id, status: opts.itaDown && id === "itamx" ? "failed" : "ok", ms: 1, days: n })),
        };
      }
      case "/api/flights/discovery": {
        const start = body.startDate as string;
        const windowDays = Number(body.windowDays ?? 1);
        const nMin = Number(body.nightsMin ?? 7);
        const nMax = Number(body.nightsMax ?? nMin);
        const cells = [];
        for (let d = 0; d < windowDays; d++)
          for (let n = nMin; n <= nMax; n++) {
            const dep = addDays(start, d);
            cells.push({ departureDate: dep, returnDate: addDays(dep, n), nights: n, price: 800 + ((d * 37 + n * 11) % 300), currency: "USD", priceKind: "reference" });
          }
        const cheapest = [...cells].sort((a, b) => a.price - b.price)[0];
        const attempts = [
          { id: "gflights", status: "ok", ms: 1, cells: cells.length },
          { id: "itamx", status: opts.itaDown ? "failed" : "ok", ms: 1, ...(opts.itaDown ? { message: "sidecar apagado" } : { cells: cells.length }) },
        ];
        return { cells, cheapest, source: "gflights+itamx", priceBasis: "reference", attempts };
      }
      case "/api/flights/verify": {
        if (opts.verify === "error") throw new ToolError("provider_error", "HTTP 500 en /api/flights/verify");
        const offer = body.offer as FlightResult;
        return { outcome: { status: "confirmed", priceUsd: offer.priceUsd } };
      }
      case "/api/flights/price-context":
        return { context: { source: "none", sampleSize: 0 } };
      case "/api/quote/research":
        return { champions: [], byDestination: [], budgetSpent: { spendUsd: 0.08 } };
      default:
        return {};
    }
  };
  return { api, calls };
}

// ---------------------------------------------------------------- modelo grabado

export interface ScriptCtx {
  messages: ChatMessage[];
  /** Resultados (JSON parseado) de las tools desde la última respuesta del modelo. */
  results: Array<{ name: string; ok: boolean; output?: unknown; error?: unknown }>;
}

export type ScriptStep =
  | { tools: Array<{ name: string; args: Record<string, unknown> }> }
  | { text: string }
  | ((ctx: ScriptCtx) => { tools: Array<{ name: string; args: Record<string, unknown> }> } | { text: string });

function lastResults(messages: ChatMessage[]): ScriptCtx["results"] {
  const out: ScriptCtx["results"] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "tool") break;
    const parsed = JSON.parse(m.content) as { ok: boolean; output?: unknown; error?: unknown };
    out.unshift({ name: m.name, ...parsed });
  }
  return out;
}

/** Un modelo que responde lo escrito en el guion, paso por paso (sin red). */
export function scriptedModel(steps: ScriptStep[], onCall?: () => void): ChatModel {
  let i = 0;
  return async (req): Promise<ChatResponse> => {
    onCall?.();
    if (req.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    const usage = { model: "scripted", promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0.0001, latencyMs: 0 };
    const raw = steps[Math.min(i++, steps.length - 1)];
    const step = typeof raw === "function" ? raw({ messages: req.messages, results: lastResults(req.messages) }) : raw;
    if ("text" in step || req.toolChoice === "none") return { content: "text" in step ? step.text : "", toolCalls: [], usage };
    return {
      content: null,
      toolCalls: step.tools.map((t, k) => ({ id: `call_${i}_${k}`, name: t.name, arguments: JSON.stringify(t.args) })),
      usage,
    };
  };
}

// ---------------------------------------------------------------- escenario

export interface AgentScenario {
  /** Id del caso del §13 (o "1a" para la variante agente de un caso del router). */
  id: string;
  title: string;
  today: string;
  /** Tope por pedido (default US$ 0,50). */
  budgetUsd?: number;
  markupPercent?: number;
  /** Opciones de la cotización (get_quote, borrador). */
  quote?: QuoteOptionInput[];
  trip: QuoteIntent;
  state?: () => QuoteSearchState;
  /** Uno o varios pedidos seguidos (los cambios pendientes se confirman entre turnos). */
  messages: string[];
  api?: FakeApiOptions;
  /** "Detener" apenas arranca la primera tool. */
  abortOnFirstTool?: boolean;
  check(o: AgentObservation): string[];
  /** Guion del modelo grabado, por turno. */
  script: ScriptStep[][];
}

export interface AgentObservation {
  turns: AgentTurnResult[];
  aborted: boolean;
  apiCalls: ApiCallLog[];
  modelCallsAfterAbort: number;
  /** El pedido después de confirmar todos los cambios pendientes. */
  trip: QuoteIntent;
  state: QuoteSearchState;
  events: AgentEvent[];
  /** Comodidades para los checks. */
  toolCalls: AgentTurnResult["toolCalls"];
  pending: PendingChange[];
  asks: number;
  /** Último texto. */
  text: string;
  latenciesMs: number[];
}

/**
 * Lo que queda después del turno, como en la UI: la ficha sincronizada con lo buscado
 * (`tripFill`, se aplica sola) y lo que haría la vendedora al tocar "Aplicar" en cada
 * cambio pendiente (el patch al pedido y los requisitos al estado).
 */
export function confirmPending(trip: QuoteIntent, state: QuoteSearchState, changes: PendingChange[], fill: TripFill | null = null) {
  let t = fill ? { ...trip, ...fill.patch } : trip;
  let s = state;
  for (const a of fill?.assumptions ?? []) {
    s = searchStateReducer(s, { type: "UPSERT_ASSUMPTION", assumption: { id: `fill-${a.field}`, text: a.text, field: a.field, confirmed: false } });
  }
  for (const c of changes) {
    if (c.action.kind !== "apply_intent") continue;
    t = { ...t, ...c.action.patch };
    for (const r of c.action.requirements?.add ?? []) s = searchStateReducer(s, { type: "UPSERT_REQUIREMENT", requirement: r });
    for (const id of c.action.requirements?.removeIds ?? []) s = searchStateReducer(s, { type: "REMOVE_REQUIREMENT", id });
  }
  return { trip: t, state: s };
}

/**
 * Corre un escenario. `modelFor(turn)` da el modelo de cada turno (el grabado del caso
 * o uno real); `onTurn` deja medir costo y latencia por turno.
 */
export async function runAgentScenario(sc: AgentScenario, modelFor: (turn: number, onCall: () => void) => ChatModel): Promise<AgentObservation> {
  const ctrl = new AbortController();
  const { api, calls } = fakeApi(sc.api ?? {}, () => ctrl.signal.aborted);
  let trip = sc.trip;
  let state = sc.state?.() ?? { intent: { assumptions: [], requirements: [] }, searches: [], focus: {}, decisions: [], budgetSpentUsd: 0 };
  const turns: AgentTurnResult[] = [];
  const events: AgentEvent[] = [];
  const history: HistoryMessage[] = [];
  const latenciesMs: number[] = [];
  let aborted = false;
  let modelCallsAfterAbort = 0;
  let n = 0;
  const newId = (p: string) => `${p}${++n}`;

  for (const [i, message] of sc.messages.entries()) {
    const started = Date.now();
    try {
      const r = await runAgentTurn(
        { message, trip, state, history: [...history], budgetUsd: sc.budgetUsd ?? 0.5, markupPercent: sc.markupPercent, quote: sc.quote, today: sc.today },
        {
          model: modelFor(i, () => {
            if (ctrl.signal.aborted) modelCallsAfterAbort++;
          }),
          api,
          signal: ctrl.signal,
          newId,
          now: () => new Date(`${sc.today}T15:00:00.000Z`),
          emit: (e) => {
            events.push(e);
            // "Detener" con la búsqueda ya en vuelo (no antes de que arranque).
            if (sc.abortOnFirstTool && e.type === "tool_start") setTimeout(() => ctrl.abort(), 5);
          },
        },
      );
      latenciesMs.push(Date.now() - started);
      turns.push(r);
      ({ trip, state } = confirmPending(trip, r.state, r.pending, r.tripFill));
      history.push({ role: "user", text: message }, { role: "assistant", text: r.text });
      // Lo mismo que deja la UI al tocar "Aplicar" (applyProposal → "Apliqué: …").
      for (const c of r.pending) {
        if (c.action.kind === "apply_intent") history.push({ role: "assistant", text: `Apliqué: ${c.action.diff.join(" · ")}.` });
      }
    } catch (err) {
      if (!(err instanceof AgentAbortedError)) throw err;
      latenciesMs.push(Date.now() - started);
      aborted = true;
      break;
    }
  }
  const toolCalls = turns.flatMap((t) => t.toolCalls);
  return {
    turns,
    aborted,
    apiCalls: calls,
    modelCallsAfterAbort,
    trip,
    state,
    events,
    toolCalls,
    pending: turns.flatMap((t) => t.pending),
    asks: turns.filter((t) => t.ask).length,
    text: turns[turns.length - 1]?.text ?? "",
    latenciesMs,
  };
}

/** Corre el escenario con su guion grabado (lo que usa el banco en CI). */
export function runScripted(sc: AgentScenario): Promise<AgentObservation> {
  return runAgentScenario(sc, (turn, onCall) => scriptedModel(sc.script[turn] ?? [{ text: "Listo." }], onCall));
}

// ---------------------------------------------------------------- ayudas para armar estados

/** Estado con búsquedas ya hechas (dataset de vuelos), como si vinieran de turnos anteriores. */
export function stateWith(searches: Array<{ id: string; results: FlightResult[]; params?: Record<string, unknown> }>, base?: QuoteSearchState): QuoteSearchState {
  let s: QuoteSearchState = base ?? { intent: { assumptions: [], requirements: [] }, searches: [], focus: {}, decisions: [], budgetSpentUsd: 0 };
  for (const x of searches) {
    const rec = buildSearchRecord({ id: x.id, tool: "search_flights", params: x.params ?? {}, at: "2026-10-20T14:00:00.000Z", costUsd: 0.002, results: x.results });
    s = searchStateReducer(s, { type: "ADD_SEARCH", search: rec });
  }
  return s;
}

/** Las tool calls con ese nombre. */
export const callsOf = (o: AgentObservation, name: string) => o.toolCalls.filter((c) => c.name === name);
/** Búsquedas nuevas (pagas) que llegaron a la API. Verificar una oferta no es "buscar de nuevo". */
export const paidApiCalls = (o: AgentObservation) =>
  o.apiCalls.filter((c) => ["/api/flights", "/api/flights/discovery", "/api/quote/research"].includes(c.path));
