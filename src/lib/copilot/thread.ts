/**
 * El hilo del copiloto (F10): UNA conversación por cotización donde conviven lo que
 * dijo el vendedor, lo que respondió la IA, lo que el agente está haciendo y lo que
 * PROPONE hacer. PURO: reducer, ruteo del input y saneo de lo persistido.
 *
 * Antes había tres chats aislados (brief, grilla, research) que no se veían entre sí.
 *
 * Regla de producto: lo que gasta (buscar, desplegar el bot) nunca se dispara solo
 * desde una respuesta de la IA: queda como Propuesta con "Aplicar" / "Descartar".
 */

import type { QuoteIntent } from "@/lib/quote/session";
import { refineIntent } from "@/lib/quote/refineIntent";
import { extractRouteFromCities } from "@/lib/ai/cityIata";
import type { Requirement } from "./state";
import { assumptionDrafts, type AssumptionDraft } from "./assumptions";
import type { DraftOption } from "./draft";
import type { OptionRow, Ranking, WhyInfo } from "./presentation";

export type WorkspaceTarget = "destinations" | "dates" | "flights" | "hotels";

export type ProposalAction =
  /** Buscar con el pedido actual (grilla o comparación de destinos). */
  | { kind: "search_intent" }
  /** Desplegar el bot sobre la grilla actual (más fechas y aeropuertos). */
  | { kind: "deploy_bot" }
  /** Comparar ida y vuelta contra comprar los tramos por separado (F6/F7-UI). */
  | { kind: "compare_structures"; offerId: string }
  /**
   * Aplicar un ajuste del pedido que toca fechas u origen (T1.3): `diff` es lo que se
   * muestra ("Salida: 15/03 → 01/04"), `patch` lo que se aplica al confirmar.
   */
  | {
      kind: "apply_intent";
      patch: Partial<QuoteIntent>;
      diff: string[];
      needsSearch: boolean;
      /** Requisitos del cliente que el agente propone sumar o quitar (Fase 3). */
      requirements?: { add: Requirement[]; removeIds: string[] };
      /** Supuestos que el agente declaró (con su chip) y quedan registrados al confirmar. */
      assumptions?: AssumptionDraft[];
    }
  /** Cambiar el markup de la opción activa (tool `set_markup` del agente): siempre se confirma. */
  | { kind: "set_markup"; percent: number; diff: string[] }
  /**
   * Plan del agente que supera el tope por pedido (T3.3): no se ejecutó. Al confirmar,
   * se vuelve a pedir el turno con estas llamadas aprobadas.
   */
  | { kind: "agent_plan"; request: string; calls: PlannedCall[]; estimateUsd: number; capUsd: number }
  /**
   * Borrador de cotización del agente (Fase 4, T4.6): las alternativas con neto, markup
   * y venta ya calculados. Al confirmar se crean las opciones; nunca se reserva.
   */
  | { kind: "draft_quote"; options: DraftOption[] };

/** Una llamada paga que el agente quiso hacer y quedó esperando el OK. */
export interface PlannedCall {
  tool: string;
  args: Record<string, unknown>;
  estimateUsd: number;
}

interface Base {
  id: string;
  /** ISO. */
  at: string;
}

export interface MessageEntry extends Base {
  type: "message";
  role: "user" | "assistant";
  text: string;
  /** De dónde salió una respuesta: IA o reglas deterministas. */
  source?: "ai" | "rules";
  /** "Ver por qué" (Fase 4, T4.5): criterios, fuente de cada precio, supuestos. */
  why?: WhyInfo;
  /** El registro del pedido que respondió (desplegable "qué hice" / pestaña Actividad IA). */
  activityId?: string;
}

export interface ActivityEntry extends Base {
  type: "activity";
  runId: string;
  summary: string;
  done: boolean;
}

export interface ProposalEntry extends Base {
  type: "proposal";
  title: string;
  detail?: string;
  action: ProposalAction;
  status: "pending" | "applied" | "dismissed";
  target?: WorkspaceTarget;
}

export interface SystemEntry extends Base {
  type: "system";
  text: string;
}

/** Un paso del plan en vivo (una tool del agente). */
export interface PlanStep {
  id: string;
  tool: string;
  label: string;
  status: "running" | "done" | "error";
  /** Estimado antes de correr y gasto real al terminar (US$). */
  estimateUsd: number;
  costUsd: number;
  error?: string;
}

/** Plan en vivo de un pedido al agente (Fase 4, T4.4): pasos, gasto y tope. */
export interface PlanEntry extends Base {
  type: "plan";
  runId: string;
  steps: PlanStep[];
  /** Gasto del pedido hasta ahora (IA + búsquedas, US$). */
  spentUsd: number;
  capUsd: number;
  status: "running" | "done" | "stopped" | "blocked" | "error";
}

/** Tarjetas de opciones de un turno (Fase 4, T4.3): uno o más rankings lado a lado. */
export interface OptionsEntry extends Base {
  type: "options";
  runId: string;
  rankings: Ranking[];
  /** Ids que la vendedora descartó (no se vuelven a mostrar en esta entrada). */
  discarded: string[];
}

/** Pregunta con opciones del agente (Fase 4, T4.2): se contesta con un clic. */
export interface AskEntry extends Base {
  type: "ask";
  question: string;
  options: string[];
  status: "pending" | "answered" | "expired";
  answer?: string;
}

/** Iniciativa del copiloto (Fase 4, T4.7): ahorro cercano, proponer alternativas… */
export interface TipEntry extends Base {
  type: "tip";
  kind: "savings" | "alternatives" | "reverify";
  text: string;
  /** El itinerario que propone (ahorro cercano). */
  itineraryId?: string;
  /** Ya se usó (o se descartó): el botón no se ofrece más. */
  done?: boolean;
}

export type ThreadEntry = MessageEntry | ActivityEntry | ProposalEntry | SystemEntry | PlanEntry | OptionsEntry | AskEntry | TipEntry;

export interface CopilotThread {
  entries: ThreadEntry[];
}

export const EMPTY_THREAD: CopilotThread = { entries: [] };
/** Tope de entradas persistidas (lo más viejo se descarta). */
export const MAX_ENTRIES = 200;

export type ThreadAction =
  | { type: "ADD"; entry: ThreadEntry }
  | { type: "UPSERT_ACTIVITY"; runId: string; summary: string; done: boolean; at: string }
  | { type: "RESOLVE_PROPOSAL"; id: string; status: "applied" | "dismissed" }
  /** Reemplaza la entrada con ese id (o la agrega): plan en vivo, tarjetas. */
  | { type: "UPSERT"; entry: ThreadEntry }
  | { type: "DISCARD_OPTION"; id: string; itineraryId: string }
  | { type: "ANSWER_ASK"; id: string; answer: string }
  | { type: "TIP_DONE"; id: string }
  | { type: "CLEAR" };

function cap(entries: ThreadEntry[]): ThreadEntry[] {
  return entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries;
}

export function threadReducer(t: CopilotThread, a: ThreadAction): CopilotThread {
  switch (a.type) {
    case "ADD": {
      let entries = t.entries;
      if (a.entry.type === "proposal") {
        const kind = a.entry.action.kind;
        // No se apilan dos propuestas pendientes iguales: la vieja queda descartada.
        entries = entries.map((e) =>
          e.type === "proposal" && e.status === "pending" && e.action.kind === kind ? { ...e, status: "dismissed" } : e,
        );
      }
      return { entries: cap([...entries, a.entry]) };
    }
    case "UPSERT_ACTIVITY": {
      const i = t.entries.findIndex((e) => e.type === "activity" && e.runId === a.runId);
      if (i < 0) {
        const entry: ActivityEntry = { id: `act-${a.runId}`, at: a.at, type: "activity", runId: a.runId, summary: a.summary, done: a.done };
        return { entries: cap([...t.entries, entry]) };
      }
      const entries = [...t.entries];
      entries[i] = { ...(entries[i] as ActivityEntry), summary: a.summary, done: a.done };
      return { entries };
    }
    case "UPSERT": {
      const i = t.entries.findIndex((e) => e.id === a.entry.id);
      if (i < 0) return { entries: cap([...t.entries, a.entry]) };
      const entries = [...t.entries];
      entries[i] = a.entry;
      return { entries };
    }
    case "DISCARD_OPTION":
      return {
        entries: t.entries.map((e) =>
          e.type === "options" && e.id === a.id && !e.discarded.includes(a.itineraryId) ? { ...e, discarded: [...e.discarded, a.itineraryId] } : e,
        ),
      };
    case "ANSWER_ASK":
      return {
        entries: t.entries.map((e) => (e.type === "ask" && e.id === a.id && e.status === "pending" ? { ...e, status: "answered", answer: a.answer } : e)),
      };
    case "TIP_DONE":
      return { entries: t.entries.map((e) => (e.type === "tip" && e.id === a.id ? { ...e, done: true } : e)) };
    case "RESOLVE_PROPOSAL":
      return {
        entries: t.entries.map((e) => (e.type === "proposal" && e.id === a.id && e.status === "pending" ? { ...e, status: a.status } : e)),
      };
    case "CLEAR":
      return EMPTY_THREAD;
    default:
      return t;
  }
}

export function pendingProposals(t: CopilotThread | undefined): ProposalEntry[] {
  return (t?.entries ?? []).filter((e): e is ProposalEntry => e.type === "proposal" && e.status === "pending");
}

export type CopilotRoute =
  | "interpret"
  | "refine"
  | "explain-research"
  | "grid-chat"
  | "explain-flights"
  | "hint";

export interface RouteContext {
  intent: QuoteIntent;
  hasResearch: boolean;
  hasGrid: boolean;
  hasFlights?: boolean;
  /** "Hoy" para resolver meses sin año (tests). */
  today?: string;
}

/**
 * A dónde va lo que escribió el vendedor en la única caja del copiloto:
 *  - sin destino todavía → es el pedido: interpretarlo;
 *  - un ajuste reconocible ("sin escalas", "no sale domingo") → aplicarlo (o pedir
 *    confirmación / repreguntar si quedó algo sin entender: ver `refineTurn`);
 *  - hay comparación de destinos → la IA la analiza;
 *  - hay grilla → la IA analiza la grilla (y puede proponer el bot);
 *  - hay vuelos en pantalla → la IA explica las opciones de vuelo;
 *  - si no, una pista de qué se puede decir.
 */
export function routeInput(text: string, ctx: RouteContext): CopilotRoute {
  const hasDestination = Boolean(ctx.intent.route?.destinations?.length);
  if (!hasDestination) return "interpret";
  // Tres o más señales de pedido ("Roma, 2 adultos, octubre, 7 noches") es un pedido
  // nuevo aunque contenga partes que también serían ajustes.
  if (briefSignals(text) >= 3) return "interpret";
  const r = refineIntent(ctx.intent, text, { today: ctx.today });
  if (r.understood || r.partial) return "refine";
  if (ctx.hasResearch) return "explain-research";
  if (ctx.hasGrid) return "grid-chat";
  if (ctx.hasFlights) return "explain-flights";
  // Un pedido nuevo completo ("Madrid, 2 adultos, octubre…") con destino ya cargado:
  // si trae varias señales de pedido o nombra una ciudad, se reinterpreta.
  if (looksLikeBrief(text)) return "interpret";
  return "hint";
}

/** Heurística barata: ¿parece un pedido de viaje nuevo y no una pregunta suelta? */
export function looksLikeBrief(text: string): boolean {
  return briefSignals(text) >= 2 || extractRouteFromCities(text).destinations.length > 0;
}

/** Cuántas señales de "pedido de viaje" trae un texto (pax, mes, noches, lugar, presupuesto). */
export function briefSignals(text: string): number {
  const t = text.toLowerCase();
  const signals = [
    /\b\d+\s*(adult|pasajer|persona|pax)/,
    /\b(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)[a-z]*\b/,
    /\b\d+\s*(a|-)\s*\d+\s*noches|\b\d+\s*noches/,
    /\b(desde|a|hacia)\s+[a-záéíóú]{3,}/,
    /usd|u\$s|us\$|presupuesto/,
  ];
  return signals.filter((r) => r.test(t)).length;
}

/** Id corto y único para entradas. */
export function entryId(prefix: string, now: string): string {
  return `${prefix}-${Date.parse(now) || Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((d): d is string => typeof d === "string") : []);
const numOr = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strOr = (v: unknown, d: string) => (typeof v === "string" ? v : d);

function optionRowFrom(v: unknown): OptionRow | null {
  if (!isRec(v) || typeof v.id !== "string" || typeof v.departureDate !== "string") return null;
  return {
    id: v.id,
    source: v.source === "bookable" ? "bookable" : "reference",
    provider: strOr(v.provider, ""),
    priceUsd: numOrNull(v.priceUsd),
    departureDate: v.departureDate,
    returnDate: typeof v.returnDate === "string" ? v.returnDate : null,
    departureTime: strOr(v.departureTime, ""),
    arrivalTime: strOr(v.arrivalTime, ""),
    route: strOr(v.route, ""),
    stops: numOr(v.stops, 0),
    via: strings(v.via),
    longestLayoverMinutes: numOrNull(v.longestLayoverMinutes),
    durationMinutes: numOrNull(v.durationMinutes),
    carriers: strings(v.carriers),
    checkedBags: numOrNull(v.checkedBags),
    layovers: (Array.isArray(v.layovers) ? v.layovers : []).filter(isRec).map((l) => ({
      airport: strOr(l.airport, ""),
      minutes: numOrNull(l.minutes),
      leg: l.leg === "inbound" ? ("inbound" as const) : ("outbound" as const),
    })),
    offerId: strOr(v.offerId, v.id),
    searchId: strOr(v.searchId, ""),
    pricedAt: strOr(v.pricedAt, ""),
    // Las tarjetas guardadas antes del ajuste 2 no traen el por persona: sin dato, 1 pasajero.
    perPersonUsd: numOrNull(v.perPersonUsd ?? (typeof v.pax === "number" ? null : v.priceUsd)),
    pax: Math.max(1, numOr(v.pax, 1)),
  };
}

function whyFrom(v: unknown): WhyInfo | undefined {
  if (!isRec(v)) return undefined;
  const criteria = (Array.isArray(v.criteria) ? v.criteria : []).filter(isRec).flatMap((c) =>
    typeof c.label === "string"
      ? [{ label: c.label, strength: c.strength === "preference" ? ("preference" as const) : ("constraint" as const), met: strings(c.met), failed: strings(c.failed) }]
      : [],
  );
  const prices = (Array.isArray(v.prices) ? v.prices : []).filter(isRec).flatMap((p) =>
    typeof p.id === "string"
      ? [{ id: p.id, priceUsd: numOrNull(p.priceUsd), perPersonUsd: numOrNull(p.perPersonUsd ?? p.priceUsd), pax: Math.max(1, numOr(p.pax, 1)), source: p.source === "bookable" ? ("bookable" as const) : ("reference" as const), provider: strOr(p.provider, ""), at: strOr(p.at, "") }]
      : [],
  );
  return { criteria, prices, assumptions: strings(v.assumptions) };
}

const TIERS = ["economica", "equilibrada", "comoda"] as const;

function draftOptionFrom(v: unknown): DraftOption | null {
  if (!isRec(v) || typeof v.itineraryId !== "string" || typeof v.label !== "string") return null;
  const tier = TIERS.find((t) => t === v.tier);
  if (!tier) return null;
  return {
    tier,
    label: v.label,
    itineraryId: v.itineraryId,
    searchId: strOr(v.searchId, ""),
    pricedAt: strOr(v.pricedAt, ""),
    provider: strOr(v.provider, ""),
    summary: strOr(v.summary, ""),
    netUsd: numOr(v.netUsd, 0),
    markupPercent: numOr(v.markupPercent, 0),
    sellUsd: numOr(v.sellUsd, 0),
    marginUsd: numOr(v.marginUsd, 0),
    ...(typeof v.markupOverride === "number" ? { markupOverride: v.markupOverride } : {}),
  };
}

function planStepFrom(v: unknown): PlanStep | null {
  if (!isRec(v) || typeof v.id !== "string" || typeof v.tool !== "string") return null;
  return {
    id: v.id,
    tool: v.tool,
    label: strOr(v.label, v.tool),
    // Un paso que quedó corriendo al cerrar la página ya no corre.
    status: v.status === "error" ? "error" : "done",
    estimateUsd: numOr(v.estimateUsd, 0),
    costUsd: numOr(v.costUsd, 0),
    ...(typeof v.error === "string" ? { error: v.error } : {}),
  };
}

const TIP_KINDS = ["savings", "alternatives", "reverify"] as const;
const PLAN_STATUS = ["done", "stopped", "blocked", "error"] as const;

/** Lee un hilo persistido sin confiar en él (datos viejos o rotos → vacío). */
export function sanitizeThread(raw: unknown): CopilotThread | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const list = (raw as { entries?: unknown }).entries;
  if (!Array.isArray(list)) return undefined;
  const entries: ThreadEntry[] = [];
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    const x = e as Record<string, unknown>;
    if (typeof x.id !== "string" || typeof x.at !== "string") continue;
    if (x.type === "message" && (x.role === "user" || x.role === "assistant") && typeof x.text === "string") {
      const why = whyFrom(x.why);
      entries.push({
        id: x.id,
        at: x.at,
        type: "message",
        role: x.role,
        text: x.text,
        source: x.source === "ai" || x.source === "rules" ? x.source : undefined,
        ...(why ? { why } : {}),
        ...(typeof x.activityId === "string" ? { activityId: x.activityId } : {}),
      });
    } else if (x.type === "activity" && typeof x.runId === "string" && typeof x.summary === "string") {
      // Una actividad que quedó "en curso" al cerrar la página ya no corre.
      entries.push({ id: x.id, at: x.at, type: "activity", runId: x.runId, summary: x.summary, done: true });
    } else if (x.type === "proposal" && typeof x.title === "string") {
      const act = x.action as { kind?: unknown; offerId?: unknown } | undefined;
      const kind = act?.kind;
      let action: ProposalAction | null = null;
      if (kind === "search_intent" || kind === "deploy_bot") {
        action = { kind };
      } else if (kind === "compare_structures" && typeof act?.offerId === "string") {
        action = { kind: "compare_structures", offerId: act.offerId };
      } else if (kind === "apply_intent") {
        const a = x.action as { patch?: unknown; diff?: unknown; needsSearch?: unknown; assumptions?: unknown };
        const diff = Array.isArray(a.diff) ? a.diff.filter((d): d is string => typeof d === "string") : [];
        const patch = a.patch && typeof a.patch === "object" ? (a.patch as Partial<QuoteIntent>) : {};
        // Las propuestas guardadas antes traen los supuestos como texto suelto.
        const assumptions = assumptionDrafts(a.assumptions);
        action = { kind: "apply_intent", patch, diff, needsSearch: a.needsSearch === true, ...(assumptions.length ? { assumptions } : {}) };
      } else if (kind === "set_markup") {
        const a = x.action as { percent?: unknown; diff?: unknown };
        if (typeof a.percent === "number" && Number.isFinite(a.percent)) {
          action = { kind: "set_markup", percent: a.percent, diff: strings(a.diff) };
        }
      } else if (kind === "draft_quote") {
        const a = x.action as { options?: unknown };
        const options = (Array.isArray(a.options) ? a.options : []).map(draftOptionFrom).filter((o): o is DraftOption => o !== null);
        if (options.length) action = { kind: "draft_quote", options };
      } else if (kind === "agent_plan") {
        const a = x.action as { request?: unknown; calls?: unknown; estimateUsd?: unknown; capUsd?: unknown };
        const calls = (Array.isArray(a.calls) ? a.calls : [])
          .filter((c): c is PlannedCall => !!c && typeof c.tool === "string" && !!c.args && typeof c.args === "object")
          .map((c) => ({ tool: c.tool, args: c.args, estimateUsd: typeof c.estimateUsd === "number" ? c.estimateUsd : 0 }));
        if (typeof a.request === "string" && calls.length) {
          action = {
            kind: "agent_plan",
            request: a.request,
            calls,
            estimateUsd: typeof a.estimateUsd === "number" ? a.estimateUsd : 0,
            capUsd: typeof a.capUsd === "number" ? a.capUsd : 0,
          };
        }
      }
      if (!action) continue;
      const status = x.status === "applied" || x.status === "dismissed" ? x.status : "dismissed"; // lo pendiente vence
      entries.push({
        id: x.id,
        at: x.at,
        type: "proposal",
        title: x.title,
        detail: typeof x.detail === "string" ? x.detail : undefined,
        action,
        status,
        target: ["destinations", "dates", "flights", "hotels"].includes(x.target as string) ? (x.target as WorkspaceTarget) : undefined,
      });
    } else if (x.type === "system" && typeof x.text === "string") {
      entries.push({ id: x.id, at: x.at, type: "system", text: x.text });
    } else if (x.type === "plan" && typeof x.runId === "string") {
      const steps = (Array.isArray(x.steps) ? x.steps : []).map(planStepFrom).filter((st): st is PlanStep => st !== null);
      const status = PLAN_STATUS.find((v) => v === x.status) ?? "stopped";
      entries.push({ id: x.id, at: x.at, type: "plan", runId: x.runId, steps, spentUsd: numOr(x.spentUsd, 0), capUsd: numOr(x.capUsd, 0), status });
    } else if (x.type === "options" && typeof x.runId === "string") {
      const rankings: Ranking[] = (Array.isArray(x.rankings) ? x.rankings : []).filter(isRec).flatMap((r) => {
        const rows = (Array.isArray(r.rows) ? r.rows : []).map(optionRowFrom).filter((o): o is OptionRow => o !== null);
        return typeof r.key === "string" && typeof r.title === "string" && rows.length ? [{ key: r.key, title: r.title, rows }] : [];
      });
      if (rankings.length) entries.push({ id: x.id, at: x.at, type: "options", runId: x.runId, rankings, discarded: strings(x.discarded) });
    } else if (x.type === "ask" && typeof x.question === "string") {
      const options = strings(x.options);
      const answered = x.status === "answered" && typeof x.answer === "string";
      // Una pregunta que quedó sin contestar al cerrar la página vence (el turno ya terminó).
      if (options.length) {
        entries.push({ id: x.id, at: x.at, type: "ask", question: x.question, options, status: answered ? "answered" : "expired", ...(answered ? { answer: x.answer as string } : {}) });
      }
    } else if (x.type === "tip" && typeof x.text === "string") {
      const kind = TIP_KINDS.find((k) => k === x.kind);
      if (kind) {
        entries.push({ id: x.id, at: x.at, type: "tip", kind, text: x.text, ...(typeof x.itineraryId === "string" ? { itineraryId: x.itineraryId } : {}), done: x.done === true });
      }
    }
  }
  return { entries: cap(entries) };
}
