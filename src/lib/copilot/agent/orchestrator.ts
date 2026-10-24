/**
 * Orquestador del agente (Fase 3, T3.1–T3.5): el loop de tool calling de UN pedido.
 *
 *   prompt único + estado compacto + historial resumido + pedido
 *     → el modelo planifica (tool calls) → política de gasto → las tools ejecutan
 *     → resultados al modelo → … → respuesta → guarda numérica → texto.
 *
 * Reglas que viven ACÁ y no en el prompt (el modelo no puede saltearlas):
 *  - Tope por pedido (IA + proveedores): un lote de llamadas pagas que lo superaría
 *    NO se ejecuta; vuelve como plan confirmable (`agent_plan`). Tope 0 = preguntar
 *    antes de cualquier búsqueda paga.
 *  - Las tools `quote-mutation` (update_search, set_markup) nunca aplican nada:
 *    vuelven como cambio pendiente que la vendedora confirma.
 *  - Guarda numérica: todo número de la respuesta sale de lo que el modelo vio en el
 *    turno; si no, un reintento y después un fallback determinista.
 *  - Máximo de iteraciones, timeout total y AbortSignal de punta a punta (modelo y
 *    proveedores comparten la señal: "Detener" corta todo, sin llamadas huérfanas).
 *
 * PURO respecto de la red: el modelo y la API llegan inyectados (`ChatModel`,
 * `ApiCaller`), así el banco corre con un modelo grabado y proveedores falsos.
 */

import type { z } from "zod";
import type { QuoteIntent } from "@/lib/quote/session";
import type { LlmCallUsage } from "@/lib/ai/openrouter";
import type { AgentTurnAccounting } from "@/lib/ai/turnLog";
import type { PlannedCall, ProposalAction } from "../thread";
import { rowsOf, searchStateReducer, type QuoteSearchState } from "../state";
import { TOOLS, getTool, runTool } from "../tools/registry";
import type { ApiCaller, ApiEventsCaller, ToolContext, ToolDisplay, ToolOutcome } from "../tools/types";
import { zodToJsonSchema } from "./jsonSchema";
import type { ChatMessage, ChatModel, ToolCall, ToolSpec } from "./model";
import { SYSTEM_PROMPT, serializeState, summarizeHistory, type HistoryMessage } from "./prompt";
import { AllowedNumbers, checkNumbers } from "./guard";
import {
  ASK_USER,
  DRAFT_QUOTE,
  GET_QUOTE,
  SET_MARKUP,
  agentOnlySpecs,
  askUserInput,
  draftQuoteInput,
  setMarkupInput,
} from "./agentTools";
import type { QuoteItem, QuoteOption } from "@/lib/quote/v2/types";
import { optionTotals, sellUsd } from "@/lib/quote/v2/selectors";
import { intentDiff, intentPatch } from "@/lib/quote/refineIntent";
import { draftOption, draftableRows, type DraftOption } from "../draft";
import {
  DEFAULT_SAVINGS_THRESHOLD_USD,
  buildWhy,
  nearbySaving,
  rankingsFromCalls,
  type Ranking,
  type WhyInfo,
} from "../presentation";
import { initiativesOf, findSearch } from "../state";
import { explicitUsd, payingPax } from "../pricing";
import { refreshShown, shownItemsFor } from "../shown";
import { criterionLabel, stepLabel } from "../presentation";
import { recommendedPicks } from "../workspaceView";
import { sourceLabel, stepParams, stepResults, tripLines, type ActivityStep, type TurnActivity } from "../activity";
import { guardAudit, stepAudit } from "../audit";
import type { AssumptionDraft } from "../assumptions";

export const DEFAULT_MAX_ITERATIONS = 6;
/**
 * Tope del turno entero. Era 90 s y cortaba pedidos enteros cuando la grilla de ITA
 * tardaba 70-80 s; ahora cada tool tiene su propio plazo (abajo) y devuelve lo que
 * tenga, así que el turno casi nunca llega acá. Es el respaldo.
 */
export const DEFAULT_TURN_TIMEOUT_MS = 120_000;
/**
 * Plazo de cada tool (ms): a esa altura devuelve lo que tenga y lo que falta sigue en
 * la pestaña (`defer`). Las de ITA/Google son las que pueden tardar.
 */
export const TOOL_SOFT_TIMEOUT_MS: Record<string, number> = {
  search_flights: 35_000,
  // Google responde en ~1 s; el calendario de ITA tarda ~50 s igual: no vale esperarlo.
  price_calendar: 20_000,
  explore_dates: 40_000,
  confirm_bookable: 30_000,
  run_research: 60_000,
};
const DEFAULT_TOOL_SOFT_MS = 25_000;
/** Si la tool no devuelve ni así, se corta (y vuelve al modelo como timeout). */
export const TOOL_HARD_GRACE_MS = 10_000;
/** Con menos de esto de turno, el modelo responde con lo que tiene (sin más tools). */
export const ANSWER_RESERVE_MS = 20_000;
/** Lo que sigue en segundo plano después de la respuesta, como mucho. */
export const BACKGROUND_MAX_MS = 150_000;
/**
 * Tools de proveedores que, pedidas en el mismo paso, corren EN PARALELO (dos
 * calendarios, búsquedas de dos rutas): solo agregan búsquedas al estado, que se unen.
 */
export const PARALLEL_SAFE_TOOLS = new Set(["search_flights", "price_calendar", "explore_dates", "confirm_bookable", "verify_price", "compare_markets", "price_context"]);

/** Une al estado actual las búsquedas que agregó una tool que corrió en paralelo con otras. */
function mergeSearches(current: QuoteSearchState, before: QuoteSearchState, after: QuoteSearchState): QuoteSearchState {
  if (current === before) return after;
  const known = new Set(before.searches.map((s) => s.id));
  let out = current;
  for (const s of after.searches) if (!known.has(s.id)) out = searchStateReducer(out, { type: "ADD_SEARCH", search: s });
  return out;
}
/** Tope de caracteres de un resultado de tool que vuelve al modelo. */
export const MAX_TOOL_RESULT_CHARS = 14_000;
const EPS = 1e-6;

// ---------------------------------------------------------------- tipos

export interface AgentTurnInput {
  message: string;
  trip: QuoteIntent;
  state: QuoteSearchState;
  history?: HistoryMessage[];
  /** Tope de este pedido (US$, IA + proveedores). */
  budgetUsd: number;
  /** Markup actual de la opción activa (para el diff de set_markup). */
  markupPercent?: number;
  /** Llamadas pagas que la vendedora ya aprobó (un plan que superaba el tope). */
  approvedPlan?: PlannedCall[];
  /** "Hoy" YYYY-MM-DD. */
  today: string;
  /** Las opciones de la cotización (para get_quote y para no duplicar el borrador). */
  quote?: QuoteOptionInput[];
  /** Ahorro mínimo que vale la pena avisar (US$, iniciativa de ahorro cercano). */
  savingsThresholdUsd?: number;
}

/** Lo que la cotización le pasa al agente de cada opción (sin los snapshots crudos). */
export type QuoteOptionInput = Pick<QuoteOption, "id" | "label" | "markupPercent" | "rounding"> & {
  items: Pick<QuoteItem, "id" | "kind" | "title" | "netUsd" | "markupPercent" | "pricedPax" | "status" | "source">[];
};

/** Una iniciativa del copiloto (T4.7), calculada sin IA y sin gasto. */
export interface Initiative {
  kind: "savings" | "alternatives";
  text: string;
  itineraryId?: string;
}

/** La ficha del pedido sincronizada con lo que el agente buscó (vacía o distinta). */
export interface TripFill {
  patch: Partial<QuoteIntent>;
  assumptions: { field: string; text: string }[];
  diff: string[];
}

export type AgentEvent =
  | { type: "plan"; calls: PlannedCall[]; estimateUsd: number; budgetUsd: number; spentUsd: number; needsConfirmation: boolean }
  | { type: "tool_start"; id: string; tool: string; args: unknown; estimateUsd: number }
  | { type: "tool_end"; id: string; tool: string; ok: boolean; costUsd: number; ms: number; error?: string }
  /** Lo que trajo una tool, para el workspace (pestañas Vuelos / Fechas), apenas termina. */
  | { type: "results"; id: string; tool: string; display: ToolDisplay }
  | { type: "text"; delta: string }
  | { type: "pending"; change: PendingChange }
  | { type: "ask"; question: string; options: string[] }
  /** Tarjetas de opciones (T4.3): los rankings que el agente consultó, con fuente. */
  | { type: "options"; rankings: Ranking[] }
  | { type: "initiative"; initiative: Initiative }
  /** La ficha sincronizada con lo que se buscó (ajuste 3): patch, supuestos y diff. */
  | { type: "trip_fill"; fill: TripFill }
  /** El registro del pedido, en vivo (se reemplaza por id). */
  | { type: "activity"; activity: TurnActivity };

export interface PendingChange {
  title: string;
  detail?: string;
  action: ProposalAction;
}

export interface AgentDeps {
  model: ChatModel;
  api: ApiCaller;
  signal?: AbortSignal;
  emit?: (e: AgentEvent) => void;
  /** Cada llamada al modelo (para el turnLog). */
  onLlm?: (usage: LlmCallUsage | null, error?: unknown) => void;
  now?: () => Date;
  newId?: (prefix: string) => string;
  maxIterations?: number;
  timeoutMs?: number;
  /** Modelo que responde (va al registro de actividad). */
  modelId?: string;
  /** Llamador en streaming (grillas que se pintan de a partes). */
  apiEvents?: ApiEventsCaller;
  /** Plazo de cada tool (ms); por defecto `TOOL_SOFT_TIMEOUT_MS` (tests). */
  toolTimeoutMs?: number;
  /** Gracia antes de cortar una tool que no devolvió (ms); por defecto `TOOL_HARD_GRACE_MS`. */
  toolHardGraceMs?: number;
}

export interface AgentTurnResult {
  text: string;
  /** "ai": texto del modelo que pasó la guarda; "fallback": determinista. */
  source: "ai" | "fallback";
  state: QuoteSearchState;
  pending: PendingChange[];
  ask: { question: string; options: string[] } | null;
  /** El plan que superaba el tope y quedó esperando el OK. */
  blockedPlan: { calls: PlannedCall[]; estimateUsd: number } | null;
  spent: { llmUsd: number; providerUsd: number; totalUsd: number };
  accounting: AgentTurnAccounting;
  /** Todas las tool calls del turno, en orden (lo que mira el banco). */
  toolCalls: { name: string; args: unknown; ok: boolean; error?: string; output?: unknown }[];
  /** Llamadas al modelo hechas. */
  llmCalls: number;
  /** Errores de tool calling del modelo (tool inexistente, JSON roto, args inválidos). */
  toolCallErrors: number;
  /** Por qué terminó el loop. */
  stoppedBy: "answer" | "ask" | "budget" | "max_iterations" | "timeout" | "llm_error";
  /** Qué hizo el copiloto en el pedido (pestaña Actividad IA, desplegable "qué hice"). */
  activity: TurnActivity;
  /**
   * Lo que siguió después de la respuesta (la fuente lenta de una grilla o un
   * calendario): sus resultados siguen saliendo por `emit` hasta `settled`. `abort` lo corta.
   */
  background: { pending: number; settled: Promise<void>; abort: () => void };
  /** Fase 4: tarjetas, "ver por qué", iniciativas y la ficha completada. */
  rankings: Ranking[];
  why: WhyInfo | null;
  initiatives: Initiative[];
  tripFill: TripFill | null;
}

export class AgentAbortedError extends Error {
  /** Lo que se alcanzó a gastar antes del "Detener" (va igual al turnLog). */
  constructor(readonly accounting?: AgentTurnAccounting) {
    super("aborted");
    this.name = "AbortError";
  }
}

// ---------------------------------------------------------------- tools expuestas

let cachedSpecs: ToolSpec[] | null = null;

/** Las tools que ve el modelo: el registry + las propias del agente. */
export function agentToolSpecs(): ToolSpec[] {
  cachedSpecs ??= [
    ...TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: zodToJsonSchema(t.input) })),
    ...agentOnlySpecs(),
  ];
  return cachedSpecs;
}

// ---------------------------------------------------------------- utilidades

const round4 = (n: number) => Math.round(n * 10000) / 10000;
export const usd = (n: number) => `US$ ${Math.round(n).toLocaleString("es-AR")}`;
const usdCents = (n: number) =>
  `US$ ${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function parseArgs(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const v = raw.trim() ? JSON.parse(raw) : {};
    return { ok: true, value: v };
  } catch {
    return { ok: false };
  }
}

function clip(s: string, max = MAX_TOOL_RESULT_CHARS): string {
  return s.length <= max ? s : `${s.slice(0, max)}… [recortado: usá query_flights con filtros o un límite menor]`;
}

function resultContent(o: ToolOutcome): string {
  return clip(
    JSON.stringify(
      o.ok
        ? { ok: true, output: o.output, ...(o.warnings.length ? { warnings: o.warnings } : {}) }
        : { ok: false, error: { code: o.error.code, message: o.error.message } },
    ),
  );
}

// ---------------------------------------------------------------- fallback determinista

type Stats = { totalUsd?: { min?: number }; perPersonUsd?: { min?: number } | null } | null;
type Prices = { bookable?: Stats; reference?: Stats };
type TopRow = { id?: string; totalUsd?: number | null; perPersonUsd?: number | null; pax?: number; source?: string };

/** "US$ 4.200 en total (US$ 2.100 por persona)"; con 1 pasajero, solo el total. */
function priceText(total: number, perPerson: number | null | undefined, pax: number | undefined): string {
  return typeof perPerson === "number" && (pax ?? 1) > 1 ? `${usd(total)} en total (${usd(perPerson)} por persona)` : usd(total);
}

function pricesLine(p: Prices | undefined, pax?: number): string {
  const parts: string[] = [];
  for (const [k, label] of [["bookable", "reservable"], ["reference", "referencia"]] as const) {
    const s = p?.[k];
    if (typeof s?.totalUsd?.min === "number") parts.push(`${label} desde ${priceText(s.totalUsd.min, s.perPersonUsd?.min, pax)}`);
  }
  return parts.join(" · ");
}

function topLine(top: TopRow[] | undefined): string {
  const first = top?.find((r) => r.id && typeof r.totalUsd === "number");
  return first
    ? `Primero: ${first.id} (${priceText(first.totalUsd as number, first.perPersonUsd, first.pax)}, ${first.source === "bookable" ? "reservable" : "referencia"}).`
    : "";
}

/** Una línea por tool corrida, con los datos tal cual vinieron (sin redactar). */
export function describeOutcome(c: AgentTurnResult["toolCalls"][number]): string {
  if (!c.ok) return `No pude correr ${c.name}: ${c.error ?? "error"}.`;
  const o = (c.output ?? {}) as Record<string, unknown>;
  switch (c.name) {
    case "search_flights":
      return [`Busqué vuelos (${o.searchId}): ${o.itineraries} itinerarios.`, pricesLine(o.prices as Prices, o.pax as number), topLine(o.top as TopRow[])]
        .filter(Boolean)
        .join(" ");
    case "query_flights":
      return [`Consulté el dataset: ${o.matched} de ${o.total} itinerarios cumplen.`, pricesLine(o.prices as Prices, typeof o.pax === "number" ? o.pax : undefined), topLine(o.top as TopRow[])]
        .filter(Boolean)
        .join(" ");
    case "compare_options": {
      const opts = (o.options as TopRow[] | undefined) ?? [];
      return `Comparé: ${opts.map((r) => `${r.id} ${typeof r.totalUsd === "number" ? priceText(r.totalUsd, r.perPersonUsd, r.pax) : "sin precio"} (${r.source === "bookable" ? "reservable" : "referencia"})`).join(" · ")}.`;
    }
    case "price_calendar": {
      const best = ((o.bestDates as { date: string; totalUsd?: number; perPersonUsd?: number }[]) ?? [])[0];
      return [
        `Calendario ITA/Google (${o.searchId}): ${o.daysWithPrice} de ${o.days} días con precio.`,
        best && typeof best.totalUsd === "number" ? `El día más barato: ${dm(best.date)}, ${priceText(best.totalUsd, best.perPersonUsd, o.pax as number)} (referencia).` : "",
      ]
        .filter(Boolean)
        .join(" ");
    }
    case "confirm_bookable": {
      const ms = (o.matches as { id: string; status: string; bookableId?: string; bookableTotalUsd?: number; bookablePerPersonUsd?: number; pax?: number }[]) ?? [];
      return `Confirmé en Ignav ${o.confirmed} de ${ms.length}: ${ms
        .map((m) => (m.status === "confirmed" && typeof m.bookableTotalUsd === "number" ? `${m.id} → ${m.bookableId} ${priceText(m.bookableTotalUsd, m.bookablePerPersonUsd, m.pax)} (reservable)` : `${m.id} no está en Ignav`))
        .join(" · ")}.`;
    }
    case "update_search":
      return `Te dejé para confirmar: ${((o.diff as string[]) ?? []).join(" · ") || "sin cambios"}.`;
    case "draft_quote_option":
      return `Borrador ${o.label}: ${o.itineraryId} · neto ${usd(Number(o.netTotalUsd))} + markup ${o.markupPercent}% = venta ${priceText(Number(o.sellTotalUsd), o.sellPerPersonUsd as number, o.pax as number)} (pendiente).`;
    case "get_quote": {
      const opts = (o.options as { index: number; label: string; pax: number; totals: { netTotalUsd: number; totalUsd: number; perPersonUsd: number; marginTotalUsd: number } }[] | undefined) ?? [];
      return opts
        .map((x) => `Opción ${x.index} (${x.label}): neto ${usd(x.totals.netTotalUsd)}, venta ${priceText(x.totals.totalUsd, x.totals.perPersonUsd, x.pax)}, ganancia ${usd(x.totals.marginTotalUsd)}.`)
        .join("\n");
    }
    case "get_state":
      return "";
    default:
      return `${c.name}: listo.`;
  }
}

function fallbackText(r: Pick<AgentTurnResult, "toolCalls" | "stoppedBy">): string {
  const lines = r.toolCalls.map(describeOutcome).filter(Boolean);
  const head =
    r.stoppedBy === "timeout"
      ? "Se me acabó el tiempo del turno; esto es lo que alcancé:"
      : r.stoppedBy === "max_iterations"
        ? "Llegué al máximo de pasos del turno; esto es lo que alcancé:"
        : r.stoppedBy === "llm_error"
          ? "La IA no respondió; esto es lo que alcancé:"
          : "No pude redactar una respuesta con números verificados; te dejo los datos tal cual:";
  if (!lines.length) {
    return r.stoppedBy === "llm_error"
      ? "La IA del copiloto no respondió. Probá de nuevo en un momento."
      : "No pude armar una respuesta verificada. Probá reformular el pedido.";
  }
  return [head, ...lines].join("\n");
}

function blockedText(estimateUsd: number, capUsd: number, spentUsd: number, n: number): string {
  const what = `${n} ${n === 1 ? "búsqueda paga" : "búsquedas pagas"}`;
  if (capUsd <= EPS) return `Para esto necesito ${what} (unos ${usdCents(estimateUsd)}). Tenés el tope en "preguntar siempre": te lo dejo para confirmar.`;
  return (
    `Para esto necesito ${what} por unos ${usdCents(estimateUsd)}` +
    `${spentUsd > EPS ? ` (ya van ${usdCents(spentUsd)} en este pedido)` : ""} y el tope por pedido es ${usdCents(capUsd)}. ` +
    "No lo corrí: te lo dejo para confirmar."
  );
}

// ---------------------------------------------------------------- cotización y ficha

/**
 * get_quote: cada opción con sus totales, con las funciones de la cotización
 * (deterministas). Los montos van en total y por persona (los pax con que se cotizó).
 */
export function quoteView(quote: QuoteOptionInput[] = [], fallbackPax = 1) {
  return {
    options: quote.map((raw, i) => {
      const o = raw as unknown as QuoteOption;
      const t = optionTotals(o);
      const pax = o.items.find((it) => it.kind === "flight")?.pricedPax ?? o.items[0]?.pricedPax ?? fallbackPax;
      return explicitUsd({
        index: i + 1,
        label: o.label,
        markupPercent: o.markupPercent,
        items: o.items.map((it) => ({
          kind: it.kind,
          title: it.title,
          netUsd: it.netUsd,
          markupPercent: typeof it.markupPercent === "number" ? it.markupPercent : o.markupPercent,
          sellUsd: sellUsd(it as QuoteItem, o),
          status: it.status,
        })),
        totals: { netUsd: t.netUsd, sellUsd: t.sellUsd, roundingUsd: t.roundingUsd, totalUsd: t.totalUsd, marginUsd: t.marginUsd, marginPct: t.marginPct, perPaxUsd: t.perPaxUsd },
        pax,
      }, pax) as Record<string, unknown>;
    }),
    note: "Ganancia = total al cliente − neto (incluye el redondeo). totalUsd = lo que paga el grupo; perPersonUsd = por persona. Calculado por el sistema.",
  };
}

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const DAY_MS = 86_400_000;
const isoPlus = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** ¿La vendedora dijo ese código de aeropuerto? */
const saidCode = (said: string, code: string) => new RegExp(`\\b${code}\\b`, "i").test(said);

/** ¿La vendedora dijo esa fecha? ("12/03", "12/3", "2027-03-12", "12 de marzo"). */
function saidDate(said: string, iso: string): boolean {
  const d = Number(iso.slice(8, 10));
  const m = Number(iso.slice(5, 7));
  const t = said.toLowerCase();
  return t.includes(iso) || new RegExp(`\\b0?${d}/0?${m}\\b`).test(t) || new RegExp(`\\b${d} de ${MONTHS[m - 1]}\\b`).test(t);
}

/**
 * La ficha del pedido sincronizada con lo que el agente BUSCÓ (ajuste 3 de la eval):
 * determinista, no depende de que el modelo se acuerde de update_search. Si el pedido
 * estaba vacío o la búsqueda sale de lo cargado (otra ruta, fechas fuera de la ventana,
 * noches fuera del rango, otros pasajeros), devuelve el patch y el diff. Buscar un
 * subconjunto de lo cargado (un aeropuerto, un día de la ventana) no cambia nada.
 *
 * Supuesto = lo que la vendedora no dijo (`said`: sus mensajes del turno y anteriores):
 * pasajeros por defecto, solo ida, una ruta o una salida que no nombró.
 *
 * Lo que un update_search pendiente del mismo turno ya propone (`pendingKeys`) no se
 * pisa: lo confirma la vendedora.
 */
export function tripFillFrom(
  trip: QuoteIntent,
  calls: AgentTurnResult["toolCalls"],
  said = "",
  pendingKeys: ReadonlySet<string> = new Set(),
): TripFill | null {
  // La última búsqueda del turno es la que queda a la vista.
  const c = [...calls].reverse().find((x) => x.ok && (x.name === "search_flights" || x.name === "explore_dates" || x.name === "price_calendar"));
  if (!c) return null;
  const a = (c.args ?? {}) as Record<string, unknown>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : []);
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const origins = strs(c.name === "search_flights" ? a.origins : a.origin).map((s) => s.toUpperCase());
  const destinations = strs(c.name === "search_flights" ? a.destinations : a.destination).map((s) => s.toUpperCase());
  if (!origins.length || !destinations.length) return null;

  const after: QuoteIntent = { ...trip };
  const assumptions: TripFill["assumptions"] = [];

  // Ruta.
  const within = (xs: string[], ys?: string[]) => !!ys?.length && xs.every((x) => ys.includes(x));
  if (!within(origins, trip.route?.origins) || !within(destinations, trip.route?.destinations)) {
    after.route = { origins, destinations };
    if (![...origins, ...destinations].every((x) => saidCode(said, x))) {
      assumptions.push({ field: "route", text: `Ruta ${origins.join(", ")} → ${destinations.join(", ")} (la tomé de la búsqueda)` });
    }
  }

  // Salida: cambia solo si lo buscado cae fuera de la ventana cargada.
  const dates = strs(a.departureDates).sort();
  const start = dates[0] ?? (typeof a.departureDate === "string" ? a.departureDate : typeof a.startDate === "string" ? a.startDate : undefined);
  if (start) {
    const windowDays = dates.length > 1 ? daysBetween(start, dates[dates.length - 1]) + 1 : num(a.windowDays) ?? num(a.days) ?? (c.name === "price_calendar" ? 30 : 1);
    const w = trip.dateWindow;
    const outside = !w || start < w.start || isoPlus(start, windowDays - 1) > isoPlus(w.start, w.windowDays - 1);
    if (outside) {
      after.dateWindow = { start, windowDays };
      if (!saidDate(said, start)) assumptions.push({ field: "dateWindow", text: `Salida desde el ${dm(start)} (la tomé de la búsqueda)` });
    }
  }

  // Noches: las del rango buscado o las de la vuelta; fuera del rango cargado, cambian.
  const ret = typeof a.returnDate === "string" && start ? daysBetween(start, a.returnDate) : undefined;
  const nMin = num(a.nightsMin) ?? num(a.nights) ?? ret;
  const nMax = num(a.nightsMax) ?? nMin;
  if (nMin !== undefined && nMax !== undefined) {
    const r = trip.nightsRange;
    if (!r || nMin < r.min || nMax > r.max) after.nightsRange = { min: nMin, max: nMax };
  } else if ((c.name === "search_flights" || c.name === "price_calendar") && !trip.nightsRange) {
    assumptions.push({ field: "nights", text: "Solo ida" });
  }

  // Pasajeros.
  const adults = num(a.adults);
  const p = trip.passengers;
  const searched = {
    adults: adults ?? p?.adults ?? 1,
    children: num(a.children) ?? p?.children ?? 0,
    infantsInSeat: num(a.infantsInSeat) ?? p?.infantsInSeat ?? 0,
    infantsOnLap: num(a.infantsOnLap) ?? p?.infantsOnLap ?? 0,
  };
  if (!p || JSON.stringify(searched) !== JSON.stringify(p)) {
    after.passengers = searched;
    if (!p && (adults === undefined || adults === 1)) {
      assumptions.push({ field: "pax", text: `${searched.adults} ${searched.adults === 1 ? "adulto" : "adultos"} (no lo dijiste)` });
    }
  }

  const patch = intentPatch(trip, after);
  for (const k of pendingKeys) delete (patch as Record<string, unknown>)[k];
  const fieldOf: Record<string, keyof QuoteIntent> = { route: "route", dateWindow: "dateWindow", nights: "nightsRange", pax: "passengers" };
  if (!Object.keys(patch).length) return null;
  return {
    patch,
    // "Solo ida" se declara aunque las noches no cambien; lo demás, solo si entra al patch.
    assumptions: assumptions.filter((x) => x.field === "nights" || fieldOf[x.field] in patch),
    diff: intentDiff(trip, { ...trip, ...patch }),
  };
}

// ---------------------------------------------------------------- loop

export async function runAgentTurn(input: AgentTurnInput, deps: AgentDeps): Promise<AgentTurnResult> {
  const emit = deps.emit ?? (() => {});
  const now = deps.now ?? (() => new Date());
  let seq = 0;
  const stamp = now().getTime().toString(36);
  const newId = deps.newId ?? ((p: string) => `${p}${stamp}${(++seq).toString(36)}`);
  const maxIterations = deps.maxIterations ?? DEFAULT_MAX_ITERATIONS;

  // Una sola señal para todo el turno: la del cliente + el timeout total.
  const ctrl = new AbortController();
  let timedOut = false;
  const turnMs = deps.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  const turnDeadline = Date.now() + turnMs;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, turnMs);
  const onAbort = () => ctrl.abort();
  if (deps.signal?.aborted) ctrl.abort();
  else deps.signal?.addEventListener("abort", onAbort, { once: true });
  const signal = ctrl.signal;
  const userAborted = () => deps.signal?.aborted === true;

  // Lo que sigue después de que una tool devolvió por su plazo (una fuente lenta).
  // Corre con su propia señal: el timeout del turno no lo corta; "Detener" sí.
  const bgCtrl = new AbortController();
  const onBgAbort = () => bgCtrl.abort();
  if (deps.signal?.aborted) bgCtrl.abort();
  else deps.signal?.addEventListener("abort", onBgAbort, { once: true });
  const deferred: Promise<void>[] = [];
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    deps.signal?.removeEventListener("abort", onAbort);
    deps.signal?.removeEventListener("abort", onBgAbort);
  };

  let state = input.state;
  let llmUsd = 0;
  let providerUsd = 0;
  let llmCalls = 0;
  let toolCallErrors = 0;
  let iterations = 0;
  let guard: AgentTurnAccounting["guard"] = "n/a";
  const guardUnsupported: number[] = [];
  const pending: PendingChange[] = [];
  const toolCalls: AgentTurnResult["toolCalls"] = [];
  const toolLog: AgentTurnAccounting["tools"] = [];
  let ask: AgentTurnResult["ask"] = null;
  let blockedPlan: AgentTurnResult["blockedPlan"] = null;
  /** Alternativas del borrador armadas en este turno (un solo cambio pendiente al final). */
  const drafts: DraftOption[] = [];
  const pax = input.trip.passengers;
  const tripPax = payingPax(pax);
  const optionMarkup = input.markupPercent ?? input.quote?.[0]?.markupPercent ?? 0;
  const approvedUsd = (input.approvedPlan ?? []).reduce((a, c) => a + c.estimateUsd, 0);
  const capUsd = Math.max(0, input.budgetUsd) + approvedUsd;

  const allowed = new AllowedNumbers();
  allowed.addText(input.message);

  // --- Actividad del pedido: qué entendió, cada tool con sus parámetros y lo que trajo
  // por fuente, errores, por qué recomendó, tiempo y costo. Se emite en vivo.
  const wallStart = Date.now();
  let llmMs = 0;
  let providersMs = 0;
  const act: TurnActivity = {
    id: newId("run"),
    at: now().toISOString(),
    request: input.message,
    status: "running",
    understood: {
      trip: tripLines(input.trip),
      assumptions: state.intent.assumptions.filter((a) => !a.confirmed).map((a) => a.text),
      requirements: state.intent.requirements.map((r) => `${r.strength === "constraint" ? "restricción" : "preferencia"}: ${r.text?.trim() || criterionLabel(r.criterion)}`),
    },
    steps: [],
    ...(deps.modelId ? { model: deps.modelId } : {}),
  };
  const pushActivity = () => emit({ type: "activity", activity: { ...act, steps: act.steps.map((s) => ({ ...s })) } });
  const stepStart = (id: string, tool: string, args: unknown, estimateUsd: number) => {
    act.steps.push({ id, tool, label: stepLabel(tool, args), params: stepParams(tool, args), status: "running", at: now().toISOString(), ms: null, estimateUsd, costUsd: 0 });
    pushActivity();
  };
  const stepEnd = (id: string, patch: Partial<ActivityStep>) => {
    const s = act.steps.find((x) => x.id === id);
    if (s) Object.assign(s, patch);
    pushActivity();
  };

  const stateText = () => serializeState(input.trip, state, { capUsd: input.budgetUsd });
  const history = summarizeHistory(input.history);
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content:
        `Hoy es ${input.today}.\n` +
        (history ? `Conversación reciente:\n${history}\n\n` : "") +
        `Estado de la cotización (JSON):\n${stateText()}\n\nPedido de la vendedora:\n${input.message}`,
    },
  ];
  // Lo último mostrado NO entra al conjunto general: la guarda lo acepta solo citado con su id.
  const { lastShown: _shown, ...stateSeen } = JSON.parse(stateText()) as Record<string, unknown>;
  allowed.addValue(stateSeen);

  const ctxFor = (call?: ToolCall, toolSignal: AbortSignal = signal): ToolContext => ({
    state,
    trip: input.trip,
    api: deps.api,
    ...(deps.apiEvents ? { apiEvents: deps.apiEvents } : {}),
    today: input.today,
    now: now().toISOString(),
    newId,
    signal: toolSignal,
    ...(call
      ? {
          // Lo parcial (una fecha que ya volvió, la fuente rápida) va a la pestaña en vivo.
          onDisplay: (display: ToolDisplay) => emit({ type: "results", id: call.id, tool: call.name, display }),
          // A esta hora la tool devuelve lo que tenga; nunca después de la reserva para responder.
          deadline:
            deps.toolTimeoutMs !== undefined
              ? Date.now() + deps.toolTimeoutMs
              : Math.max(Date.now() + 5_000, Math.min(Date.now() + (TOOL_SOFT_TIMEOUT_MS[call.name] ?? DEFAULT_TOOL_SOFT_MS), turnDeadline - ANSWER_RESERVE_MS)),
          defer: (work: Promise<unknown>, describe: () => string) => {
            const p = work
              .then(() => {
                stepEnd(call.id, { late: { at: new Date().toISOString(), summary: describe() } });
              })
              .catch(() => {});
            deferred.push(p);
          },
        }
      : {}),
  });

  const accountingNow = (): AgentTurnAccounting => ({
    budgetUsd: input.budgetUsd,
    providerUsd: round4(providerUsd),
    totalUsd: round4(llmUsd + providerUsd),
    iterations,
    tools: toolLog,
    guard,
    ...(guardUnsupported.length ? { guardUnsupported } : {}),
    ...(blockedPlan ? { blockedPlanUsd: blockedPlan.estimateUsd } : {}),
    pending: pending.length,
    asked: ask !== null,
  });

  const finish = (text: string, source: AgentTurnResult["source"], stoppedBy: AgentTurnResult["stoppedBy"]): AgentTurnResult => {
    clearTimeout(timer);
    deps.signal?.removeEventListener("abort", onAbort);
    // Lo que se mostró queda registrado: "la segunda opción anterior" se resuelve por id.
    const cited = rowsOf(state)
      .map((r) => r.id)
      .filter((id) => text.includes(id))
      .sort((a, b) => text.indexOf(a) - text.indexOf(b))
      .slice(0, 10);
    if (source === "ai") {
      if (cited.length) {
        state = searchStateReducer(state, {
          type: "ADD_DECISION",
          decision: { id: newId("d"), at: now().toISOString(), by: "agent", text: `Mostré, en este orden: ${cited.join(", ")}`, itineraryIds: cited },
        });
      }
    }
    // --- Fase 4: lo que el hilo muestra además del texto (determinista, sin IA ni gasto).
    // El borrador: las alternativas del turno en UN cambio pendiente.
    if (drafts.length) {
      const change: PendingChange = {
        title: drafts.length === 1 ? `Borrador: opción ${drafts[0].label}` : `Borrador: ${drafts.length} alternativas para el cliente`,
        detail: drafts.map((d) => `${d.label}: ${d.itineraryId}`).join(" · "),
        action: { kind: "draft_quote", options: drafts },
      };
      pending.push(change);
      emit({ type: "pending", change });
    }
    const rankings = stoppedBy === "ask" || stoppedBy === "budget" ? [] : rankingsFromCalls(toolCalls, state, tripPax);
    if (rankings.length) emit({ type: "options", rankings });
    // La ficha queda al día con lo buscado (determinista); lo que propone un update_search pendiente, no.
    const said = [...(input.history ?? []).filter((m) => m.role === "user").map((m) => m.text), input.message].join("\n");
    const pendingKeys = new Set(pending.flatMap((p) => (p.action.kind === "apply_intent" ? Object.keys(p.action.patch) : [])));
    const tripFill = stoppedBy === "budget" ? null : tripFillFrom(input.trip, toolCalls, said, pendingKeys);
    if (tripFill) emit({ type: "trip_fill", fill: tripFill });
    const pendingAssumptions = pending.flatMap((p) => (p.action.kind === "apply_intent" ? (p.action.assumptions ?? []).map((a) => a.text) : []));
    const why = buildWhy(
      state,
      cited.length ? cited : rankings.map((r) => r.rows[0]?.id).filter((id): id is string => !!id),
      [...pendingAssumptions, ...(tripFill?.assumptions.map((x) => x.text) ?? [])],
      tripPax,
    );
    const initiatives: Initiative[] = [];
    const searched = toolCalls.some((c) => c.ok && ["search_flights", "explore_dates", "price_calendar", "confirm_bookable", "run_research"].includes(c.name));
    // Ahorro cercano: sobre la primera opción que se mostró, una vez por búsqueda.
    const anchor = rankings[0]?.rows[0]?.id ?? cited[0];
    if (anchor) {
      const s = nearbySaving(state, anchor, input.savingsThresholdUsd ?? DEFAULT_SAVINGS_THRESHOLD_USD);
      const search = s ? findSearch(state, s.searchId) : undefined;
      if (s && search && !initiativesOf(search).includes("savings")) {
        state = searchStateReducer(state, { type: "MARK_INITIATIVE", searchId: s.searchId, key: "savings" });
        initiatives.push({
          kind: "savings",
          itineraryId: s.id,
          text: `Ahorro cercano: ${s.reason} sale ${usd(s.deltaUsd)} menos que ${s.anchorId} (${s.id}, misma fuente y no más escalas).`,
        });
      }
    }
    // Al terminar una búsqueda: proponer las 3 alternativas (gratis, con lo cargado).
    if (searched && !drafts.length && !(input.quote ?? []).some((o) => o.items.some((i) => i.kind === "flight")) && draftableRows(state).length >= 2) {
      initiatives.push({ kind: "alternatives", text: "¿Te armo el borrador con 3 alternativas (Económica, Equilibrada, Cómoda) con lo que ya encontré? Es gratis." });
    }
    for (const i of initiatives) emit({ type: "initiative", initiative: i });

    // Lo que la vendedora vio en este turno (texto, tarjetas, borrador) queda en el estado,
    // con el precio vigente; lo anterior se actualiza si hubo una re-verificación.
    const seen = [...cited, ...rankings.flatMap((r) => r.rows.map((x) => x.id)), ...drafts.map((d) => d.itineraryId)];
    state = { ...state, ...(state.shown?.length ? { shown: refreshShown(state, tripPax) } : {}) };
    const items = shownItemsFor(state, seen, now().toISOString(), tripPax);
    if (items.length) state = searchStateReducer(state, { type: "RECORD_SHOWN", items });

    // El registro del pedido, completo.
    const picks = recommendedPicks(rankings);
    act.understood.assumptions = [...new Set([...act.understood.assumptions, ...pendingAssumptions, ...(tripFill?.assumptions.map((x) => x.text) ?? [])])];
    if (tripFill) act.understood.trip = tripLines({ ...input.trip, ...tripFill.patch });
    act.recommendation = {
      picks: picks.map((p) => ({ label: p.label, id: p.row.id, source: p.row.source, provider: p.row.provider, totalUsd: p.row.priceUsd })),
      reasons: [
        ...(why?.criteria ?? []).map((c) => `${c.label}: ${c.met.length ? `cumplen ${c.met.join(", ")}` : "ninguna cumple"}${c.failed.length ? `; no cumplen ${c.failed.join(", ")}` : ""}`),
        ...(why?.prices ?? []).map((x) => `${x.id}: ${typeof x.priceUsd === "number" ? `US$ ${Math.round(x.priceUsd).toLocaleString("es-AR")}` : "s/precio"} ${x.source === "bookable" ? "reservable" : "referencia"} (${sourceLabel(x.provider)})`),
      ],
    };
    act.answer = { source, stoppedBy, guard, excerpt: text.slice(0, 400) };
    act.timing = { totalMs: Date.now() - wallStart, llmMs, providersMs };
    act.cost = { llmUsd: round4(llmUsd), providerUsd: round4(providerUsd), totalUsd: round4(llmUsd + providerUsd), budgetUsd: input.budgetUsd };
    act.status = stoppedBy === "budget" ? "blocked" : stoppedBy === "llm_error" ? "error" : "done";

    // Cada monto de la respuesta, con las filas que lo respaldan; y lo que la guarda rechazó antes.
    act.guardAudit = guardAudit(text, guard, guardUnsupported, state, tripPax);
    pushActivity();

    for (const chunk of text.match(/[\s\S]{1,48}(\s|$)/g) ?? [text]) emit({ type: "text", delta: chunk });
    const pendingBg = deferred.length;
    const settled = Promise.allSettled(deferred).then(() => cleanup());
    return {
      background: { pending: pendingBg, settled, abort: () => bgCtrl.abort() },
      activity: { ...act, steps: act.steps.map((s) => ({ ...s })) },
      rankings,
      why,
      initiatives,
      tripFill,
      text,
      source,
      state,
      pending,
      ask,
      blockedPlan,
      spent: { llmUsd: round4(llmUsd), providerUsd: round4(providerUsd), totalUsd: round4(llmUsd + providerUsd) },
      accounting: accountingNow(),
      toolCalls,
      llmCalls,
      toolCallErrors,
      stoppedBy,
    };
  };

  const checkAbort = () => {
    if (userAborted()) {
      act.status = "stopped";
      for (const s of act.steps) if (s.status === "running") Object.assign(s, { status: "error", error: "detenido" });
      clearTimeout(timer);
      throw new AgentAbortedError(accountingNow());
    }
  };

  /** Corre UNA tool call (ya aprobada por la política de gasto) y devuelve el contenido para el modelo. */
  const execute = async (call: ToolCall, args: unknown): Promise<string> => {
    if (call.name === SET_MARKUP) {
      const parsed = setMarkupInput.safeParse(args);
      if (!parsed.success) {
        toolCallErrors++;
        toolCalls.push({ name: call.name, args, ok: false, error: "invalid_args" });
        return JSON.stringify({ ok: false, error: { code: "invalid_args", message: parsed.error.issues.map((i) => i.message).join("; ") } });
      }
      const before = input.markupPercent;
      const diff = [`Markup: ${before !== undefined ? `${before}%` : "actual"} → ${parsed.data.percent}%`];
      const change: PendingChange = { title: "Cambiar el markup", detail: diff.join(" · "), action: { kind: "set_markup", percent: parsed.data.percent, diff } };
      pending.push(change);
      emit({ type: "pending", change });
      const output = { pending: true, diff, note: "Queda pendiente: la vendedora lo confirma. No se manda nada al cliente." };
      stepStart(call.id, call.name, args, 0);
      stepEnd(call.id, { status: "ok", ms: 0, summary: `pendiente: ${diff.join(" · ")}` });
      toolCalls.push({ name: call.name, args, ok: true, output });
      allowed.addValue(output);
      return JSON.stringify({ ok: true, output });
    }

    if (call.name === DRAFT_QUOTE || call.name === GET_QUOTE) {
      emit({ type: "tool_start", id: call.id, tool: call.name, args, estimateUsd: 0 });
      stepStart(call.id, call.name, args, 0);
      const fail = (code: string, message: string) => {
        stepEnd(call.id, { status: "error", ms: 0, error: message });
        if (code === "invalid_args") toolCallErrors++;
        toolCalls.push({ name: call.name, args, ok: false, error: message });
        toolLog.push({ name: call.name, ok: false, costUsd: 0, ms: 0, error: code });
        emit({ type: "tool_end", id: call.id, tool: call.name, ok: false, costUsd: 0, ms: 0, error: message });
        allowed.addValue(message);
        return JSON.stringify({ ok: false, error: { code, message } });
      };
      let output: unknown;
      if (call.name === GET_QUOTE) {
        output = quoteView(input.quote, tripPax);
      } else {
        const parsed = draftQuoteInput.safeParse(args);
        if (!parsed.success) return fail("invalid_args", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
        // Sin itineraryId, cada nivel elige el suyo sin repetir (pickTiers).
        const r = draftOption(state, parsed.data.tier, {
          itineraryId: parsed.data.itineraryId,
          pax,
          optionMarkup,
          markupPercent: parsed.data.markupPercent,
        });
        if (!r.ok) return fail(r.error.code, r.error.message);
        const prev = drafts.findIndex((d) => d.tier === r.option.tier);
        if (prev >= 0) drafts.splice(prev, 1, r.option);
        else drafts.push(r.option);
        output = {
          pending: true,
          pax: tripPax,
          ...(explicitUsd(r.option, tripPax) as Record<string, unknown>),
          note: "Queda en el borrador pendiente: la vendedora lo confirma. Nunca se reserva. Montos: total del grupo (…TotalUsd) y por persona (…PerPersonUsd).",
        };
      }
      toolCalls.push({ name: call.name, args, ok: true, output });
      stepEnd(call.id, {
        status: "ok",
        ms: 0,
        summary: call.name === GET_QUOTE ? "leí las opciones de la cotización" : `borrador pendiente: ${String((output as { label?: string }).label ?? "")} ${String((output as { itineraryId?: string }).itineraryId ?? "")}`.trim(),
      });
      toolLog.push({ name: call.name, ok: true, costUsd: 0, ms: 0 });
      emit({ type: "tool_end", id: call.id, tool: call.name, ok: true, costUsd: 0, ms: 0 });
      allowed.addValue(output);
      return clip(JSON.stringify({ ok: true, output }));
    }

    const tool = getTool(call.name);
    const estimateUsd = tool?.cost.kind === "paid" ? estimateOf(call.name, args) : 0;
    emit({ type: "tool_start", id: call.id, tool: call.name, args, estimateUsd });
    stepStart(call.id, call.name, args, estimateUsd);
    checkAbort();
    const started = Date.now();
    // Señal propia de la tool: la corta el turno, "Detener" o su plazo duro. Lo que la
    // tool difiere sigue con la señal de segundo plano (no la corta el plazo).
    const toolCtrl = new AbortController();
    const linkAbort = () => toolCtrl.abort();
    signal.addEventListener("abort", linkAbort, { once: true });
    const bgLink = () => toolCtrl.abort();
    bgCtrl.signal.addEventListener("abort", bgLink, { once: true });
    const ctx = ctxFor(call, toolCtrl.signal);
    let hardTimedOut = false;
    const hardMs = Math.max(deps.toolHardGraceMs !== undefined ? 1 : 1_000, (ctx.deadline ?? Date.now()) - Date.now() + (deps.toolHardGraceMs ?? TOOL_HARD_GRACE_MS));
    const hard = setTimeout(() => {
      hardTimedOut = true;
      toolCtrl.abort();
    }, hardMs);
    let outcome = await runTool(call.name, args, ctx);
    clearTimeout(hard);
    // Si la tool devolvió a tiempo, lo que dejó corriendo solo lo corta "Detener".
    signal.removeEventListener("abort", linkAbort);
    if (hardTimedOut && !userAborted() && !timedOut) {
      const message = `${stepLabel(call.name, args)}: no respondió en ${Math.round(hardMs / 1000)} s. Seguí con lo que hay.`;
      outcome = { ok: false, tool: call.name, error: { code: "timeout", message }, state: outcome.state, spentUsd: outcome.spentUsd };
    }
    const ms = Date.now() - started;
    providersMs += ms;
    const results = outcome.ok ? stepResults(call.name, outcome.output) : {};
    const merged = mergeSearches(state, ctx.state, outcome.state);
    // Solo ids y parámetros: las filas quedan en el estado y la auditoría las lee de ahí.
    const audit = outcome.ok ? stepAudit(call.name, args, outcome.output, merged) : undefined;
    stepEnd(call.id, {
      status: outcome.ok ? "ok" : outcome.error.code === "timeout" ? "timeout" : "error",
      ms,
      costUsd: round4(outcome.spentUsd),
      ...results,
      ...(audit ? { audit } : {}),
      ...(outcome.ok ? (outcome.warnings.length ? { notes: outcome.warnings.slice(0, 8) } : {}) : { error: outcome.error.message }),
    });
    state = merged;
    providerUsd += outcome.spentUsd;
    if (!outcome.ok && (outcome.error.code === "unknown_tool" || outcome.error.code === "invalid_args")) toolCallErrors++;
    emit({
      type: "tool_end",
      id: call.id,
      tool: call.name,
      ok: outcome.ok,
      costUsd: round4(outcome.spentUsd),
      ms,
      ...(outcome.ok ? {} : { error: outcome.error.message }),
    });
    if (outcome.ok && outcome.display) emit({ type: "results", id: call.id, tool: call.name, display: outcome.display });
    toolLog.push({
      name: call.name,
      ok: outcome.ok,
      costUsd: round4(outcome.spentUsd),
      ms,
      ...(outcome.ok ? {} : { error: outcome.error.code }),
      params: stepParams(call.name, args).slice(0, 8),
      ...(results.summary ? { results: results.summary } : {}),
    });
    toolCalls.push({ name: call.name, args, ok: outcome.ok, ...(outcome.ok ? { output: outcome.output } : { error: outcome.error.message }) });
    allowed.addValue(outcome.ok ? outcome.output : outcome.error.message);

    if (outcome.ok && tool?.cost.kind === "quote-mutation") {
      const o = outcome.output as {
        proposal?: Extract<ProposalAction, { kind: "apply_intent" }>;
        diff?: string[];
        requirements?: { add: never[]; removeIds: string[] };
        assumptions?: AssumptionDraft[];
        unchanged?: boolean;
      };
      if (o.proposal && !o.unchanged) {
        const change: PendingChange = {
          title: "Cambiar el pedido",
          detail: (o.diff ?? []).join(" · "),
          action: { ...o.proposal, requirements: o.requirements, assumptions: o.assumptions },
        };
        pending.push(change);
        emit({ type: "pending", change });
      }
    }
    return resultContent(outcome);
  };

  const estimateOf = (name: string, args: unknown): number => {
    const tool = getTool(name);
    if (!tool || tool.cost.kind !== "paid") return 0;
    const p = (tool.input as z.ZodTypeAny).safeParse(args ?? {});
    return p.success ? tool.cost.estimateUsd(p.data) : 0;
  };

  try {
    // 1) Un plan aprobado se ejecuta tal cual, antes de volver a preguntarle al modelo.
    if (input.approvedPlan?.length) {
      const calls: ToolCall[] = input.approvedPlan.map((c, i) => ({ id: `approved_${i}`, name: c.tool, arguments: JSON.stringify(c.args) }));
      messages.push({ role: "assistant", content: null, tool_calls: calls });
      for (const [i, c] of calls.entries()) {
        const content = await execute(c, input.approvedPlan[i].args);
        messages.push({ role: "tool", tool_call_id: c.id, name: c.name, content });
        checkAbort();
      }
      messages.push({ role: "user", content: "La vendedora aprobó y se corrió el plan de arriba. Analizá los resultados y respondé." });
    }

    let retriedGuard = false;
    for (;;) {
      checkAbort();
      if (timedOut) return finish(fallbackText({ toolCalls, stoppedBy: "timeout" }), "fallback", "timeout");
      // Último paso: por iteraciones o porque queda poco turno (responde con lo que tiene).
      const lastStep = iterations >= maxIterations - 1 || turnDeadline - Date.now() < ANSWER_RESERVE_MS;
      let res;
      try {
        llmCalls++;
        res = await deps.model({ messages, tools: agentToolSpecs(), signal, toolChoice: lastStep || retriedGuard ? "none" : "auto" });
        deps.onLlm?.(res.usage);
        llmMs += res.usage.latencyMs ?? 0;
        llmUsd += res.usage.costUsd ?? 0;
      } catch (err) {
        deps.onLlm?.(null, err);
        checkAbort();
        if (timedOut) return finish(fallbackText({ toolCalls, stoppedBy: "timeout" }), "fallback", "timeout");
        return finish(fallbackText({ toolCalls, stoppedBy: "llm_error" }), "fallback", "llm_error");
      }
      iterations++;
      checkAbort();

      // El modelo planifica: tool calls.
      if (res.toolCalls.length && !retriedGuard) {
        const parsed = res.toolCalls.map((c) => ({ call: c, args: parseArgs(c.arguments) }));

        // ask_user corta el turno: una sola pregunta, con opciones.
        const askCall = parsed.find((p) => p.call.name === ASK_USER);
        if (askCall) {
          const a = askCall.args.ok ? askUserInput.safeParse(askCall.args.value) : null;
          if (a?.success) {
            ask = { question: a.data.question, options: a.data.options };
            toolCalls.push({ name: ASK_USER, args: a.data, ok: true });
            stepStart(askCall.call.id, ASK_USER, a.data, 0);
            stepEnd(askCall.call.id, { status: "ok", ms: 0, summary: a.data.question });
            emit({ type: "ask", ...ask });
            return finish(a.data.question, "ai", "ask");
          }
          toolCallErrors++;
        }

        // Política de gasto: el lote de llamadas pagas entra entero en el tope, o no corre.
        // Una tool "paga" que con esos argumentos no cuesta nada (ITA/Google) corre siempre.
        const planned: PlannedCall[] = parsed
          .filter((p) => p.args.ok && getTool(p.call.name)?.cost.kind === "paid")
          .map((p) => ({ tool: p.call.name, args: (p.args as { value: Record<string, unknown> }).value, estimateUsd: estimateOf(p.call.name, (p.args as { value: unknown }).value) }))
          .filter((c) => c.estimateUsd > EPS);
        const estimateUsd = round4(planned.reduce((a, c) => a + c.estimateUsd, 0));
        const spentUsd = llmUsd + providerUsd;
        const over = planned.length > 0 && spentUsd + estimateUsd > capUsd + EPS;
        emit({ type: "plan", calls: planned, estimateUsd, budgetUsd: input.budgetUsd, spentUsd: round4(spentUsd), needsConfirmation: over });
        if (over) {
          blockedPlan = { calls: planned, estimateUsd };
          for (const [i, c] of planned.entries()) {
            act.steps.push({ id: `blocked_${i}`, tool: c.tool, label: stepLabel(c.tool, c.args), params: stepParams(c.tool, c.args), status: "blocked", at: now().toISOString(), ms: null, estimateUsd: c.estimateUsd, costUsd: 0 });
          }
          const change: PendingChange = {
            title: `Correr ${planned.length === 1 ? "la búsqueda" : `${planned.length} búsquedas`} (${usdCents(estimateUsd)})`,
            detail: planned.map((c) => c.tool).join(" · "),
            action: { kind: "agent_plan", request: input.message, calls: planned, estimateUsd, capUsd: input.budgetUsd },
          };
          pending.push(change);
          emit({ type: "pending", change });
          return finish(blockedText(estimateUsd, input.budgetUsd, round4(spentUsd), planned.length), "ai", "budget");
        }

        messages.push({ role: "assistant", content: res.content, tool_calls: res.toolCalls });
        const runOne = async (p: (typeof parsed)[number]): Promise<string> => {
          if (!p.args.ok) {
            toolCallErrors++;
            toolCalls.push({ name: p.call.name, args: p.call.arguments, ok: false, error: "invalid_json" });
            return JSON.stringify({ ok: false, error: { code: "invalid_args", message: "Los argumentos no son JSON válido." } });
          }
          if (p.call.name === ASK_USER) {
            return JSON.stringify({ ok: false, error: { code: "invalid_args", message: "ask_user necesita question y 2 a 4 options." } });
          }
          return execute(p.call, p.args.value);
        };
        // Varias búsquedas independientes del mismo paso (dos calendarios, dos rutas) corren
        // juntas: el paso tarda lo que la más lenta, no la suma. Lo demás, en orden.
        if (parsed.length > 1 && parsed.every((p) => p.args.ok && PARALLEL_SAFE_TOOLS.has(p.call.name))) {
          const contents = await Promise.all(parsed.map(runOne));
          parsed.forEach((p, i) => messages.push({ role: "tool", tool_call_id: p.call.id, name: p.call.name, content: contents[i] }));
          checkAbort();
          if (timedOut) return finish(fallbackText({ toolCalls, stoppedBy: "timeout" }), "fallback", "timeout");
        } else {
          for (const p of parsed) {
            const content = await runOne(p);
            messages.push({ role: "tool", tool_call_id: p.call.id, name: p.call.name, content });
            checkAbort();
            if (timedOut) return finish(fallbackText({ toolCalls, stoppedBy: "timeout" }), "fallback", "timeout");
          }
        }
        if (iterations >= maxIterations) return finish(fallbackText({ toolCalls, stoppedBy: "max_iterations" }), "fallback", "max_iterations");
        continue;
      }

      // Respuesta final: guarda numérica (un reintento, después fallback).
      const text = (res.content ?? "").trim();
      if (!text) return finish(fallbackText({ toolCalls, stoppedBy: "answer" }), "fallback", "answer");
      const verdict = checkNumbers(text, allowed.seal(), refreshShown(state, tripPax));
      if (verdict.ok) {
        guard = retriedGuard ? "retry" : "ok";
        return finish(text, "ai", "answer");
      }
      guardUnsupported.push(...verdict.unsupported);
      if (retriedGuard) {
        guard = "fallback";
        return finish(fallbackText({ toolCalls, stoppedBy: "answer" }), "fallback", "answer");
      }
      retriedGuard = true;
      messages.push({ role: "assistant", content: text });
      messages.push({
        role: "user",
        content:
          `Revisión automática: tu respuesta tiene números que no salen de los resultados de las herramientas ni del estado: ${verdict.unsupported.join(", ")}. ` +
          "Reescribila usando SOLO números que aparezcan tal cual en esos resultados (o sacalos). No llames herramientas.",
      });
    }
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener("abort", onAbort);
    // Sin trabajo en segundo plano (o si el turno terminó con error), no queda nada corriendo.
    if (!deferred.length) cleanup();
  }
}
