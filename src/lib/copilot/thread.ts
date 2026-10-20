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
      /** Supuestos que el agente declaró y quedan registrados al confirmar. */
      assumptions?: string[];
    }
  /** Cambiar el markup de la opción activa (tool `set_markup` del agente): siempre se confirma. */
  | { kind: "set_markup"; percent: number; diff: string[] }
  /**
   * Plan del agente que supera el tope por pedido (T3.3): no se ejecutó. Al confirmar,
   * se vuelve a pedir el turno con estas llamadas aprobadas.
   */
  | { kind: "agent_plan"; request: string; calls: PlannedCall[]; estimateUsd: number; capUsd: number };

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

export type ThreadEntry = MessageEntry | ActivityEntry | ProposalEntry | SystemEntry;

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
      entries.push({ id: x.id, at: x.at, type: "message", role: x.role, text: x.text, source: x.source === "ai" || x.source === "rules" ? x.source : undefined });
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
        const a = x.action as { patch?: unknown; diff?: unknown; needsSearch?: unknown };
        const diff = Array.isArray(a.diff) ? a.diff.filter((d): d is string => typeof d === "string") : [];
        const patch = a.patch && typeof a.patch === "object" ? (a.patch as Partial<QuoteIntent>) : {};
        action = { kind: "apply_intent", patch, diff, needsSearch: a.needsSearch === true };
      } else if (kind === "set_markup") {
        const a = x.action as { percent?: unknown; diff?: unknown };
        if (typeof a.percent === "number" && Number.isFinite(a.percent)) {
          action = { kind: "set_markup", percent: a.percent, diff: strings(a.diff) };
        }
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
    }
  }
  return { entries: cap(entries) };
}
