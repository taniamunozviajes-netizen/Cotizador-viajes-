/**
 * Cliente (navegador) de POST /api/copilot/turn: manda el pedido y reparte los
 * eventos SSE. Sin estado propio: el controlador decide qué mostrar.
 */

import type { QuoteIntent } from "@/lib/quote/session";
import type { QuoteSearchState } from "../state";
import type { PlannedCall } from "../thread";
import type { HistoryMessage } from "./prompt";
import type { Initiative, PendingChange, QuoteOptionInput, TripFill } from "./orchestrator";
import type { Ranking, WhyInfo } from "../presentation";
import type { ToolDisplay } from "../tools/types";
import type { TurnActivity } from "../activity";

/** El flag se fija al compilar (next.config expone COPILOT_AGENT). */
export const AGENT_ENABLED = process.env.NEXT_PUBLIC_COPILOT_AGENT === "1";

/** Opciones del selector "Tope por pedido" (US$). 0 = preguntar siempre. */
export const BUDGET_OPTIONS = [0, 0.1, 0.25, 0.5, 1] as const;

export function budgetLabel(usd: number): string {
  return usd <= 0 ? "Preguntar siempre" : `Hasta US$ ${usd.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface AgentTurnBody {
  message: string;
  trip: QuoteIntent;
  state?: QuoteSearchState;
  history?: HistoryMessage[];
  markupPercent?: number;
  approvedPlan?: PlannedCall[];
  quote?: QuoteOptionInput[];
}

export interface AgentDone {
  text: string;
  source: "ai" | "fallback";
  stoppedBy: string;
  state: QuoteSearchState;
  pending: PendingChange[];
  ask: { question: string; options: string[] } | null;
  rankings: Ranking[];
  why: WhyInfo | null;
  initiatives: Initiative[];
  tripFill: TripFill | null;
  /** El registro del pedido (llega en vivo por `onActivity`). */
  activityId: string;
  spent: { llmUsd: number; providerUsd: number; totalUsd: number };
  budgetUsd: number;
  model: string;
  /** Cuántas cosas siguen cargando después de la respuesta (llegan hasta `onClose`). */
  background?: number;
}

export interface AgentHandlers {
  onPlan?: (p: { calls: PlannedCall[]; estimateUsd: number; needsConfirmation: boolean }) => void;
  onToolStart?: (t: { id: string; tool: string; args: unknown; estimateUsd: number }) => void;
  onToolEnd?: (t: { id: string; tool: string; ok: boolean; costUsd: number; error?: string }) => void;
  onPending?: (c: PendingChange) => void;
  onAsk?: (q: { question: string; options: string[] }) => void;
  onText?: (delta: string) => void;
  onOptions?: (rankings: Ranking[]) => void;
  /** El registro del pedido, en vivo (se reemplaza por id). */
  onActivity?: (a: TurnActivity) => void;
  /** Resultados de una tool para el workspace, apenas termina (no al final del turno). */
  onResults?: (r: { id: string; tool: string; display: ToolDisplay }) => void;
  onInitiative?: (i: Initiative) => void;
  /** La ficha se sincronizó con lo buscado (se aplica con `done.tripFill`). */
  onTripFill?: (f: TripFill) => void;
  /** Se cerró el stream (después de `done`, cuando terminó lo que seguía cargando). */
  onClose?: () => void;
}

export class AgentUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentUnavailableError";
  }
}

/**
 * Corre un turno. Resuelve con `done` APENAS llega: la respuesta no espera a lo que
 * sigue cargando (una fuente lenta); el stream se sigue leyendo y lo tardío llega por
 * los handlers hasta `onClose`. Lanza si el server responde error antes de `done` (o
 * AbortError al Detener).
 */
export async function streamAgentTurn(body: AgentTurnBody, signal: AbortSignal, h: AgentHandlers = {}): Promise<AgentDone> {
  const res = await fetch("/api/copilot/turn", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new AgentUnavailableError(data?.error?.message ?? `El copiloto respondió ${res.status}.`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done: AgentDone | null = null;
  let resolveDone: (d: AgentDone) => void = () => {};
  let rejectDone: (e: unknown) => void = () => {};
  const doneP = new Promise<AgentDone>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const read = async () => {
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const evLine = chunk.split("\n").find((l) => l.startsWith("event:"));
        const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!evLine || !dataLine) continue;
        const event = evLine.slice(6).trim();
        const data = JSON.parse(dataLine.slice(5).trim());
        if (event === "plan") h.onPlan?.(data);
        else if (event === "tool_start") h.onToolStart?.(data);
        else if (event === "tool_end") h.onToolEnd?.(data);
        else if (event === "pending") h.onPending?.(data.change);
        else if (event === "ask") h.onAsk?.(data);
        else if (event === "text") h.onText?.(data.delta);
        else if (event === "options") h.onOptions?.(data.rankings);
        else if (event === "results") h.onResults?.(data);
        else if (event === "activity") h.onActivity?.(data.activity);
        else if (event === "initiative") h.onInitiative?.(data.initiative);
        else if (event === "trip_fill") h.onTripFill?.(data.fill);
        else if (event === "done") {
          done = data as AgentDone;
          resolveDone(done);
        } else if (event === "error") throw new AgentUnavailableError(data?.error?.message ?? "El copiloto no pudo completar el pedido.");
      }
    }
  };
  read()
    .then(() => {
      if (!done) rejectDone(new AgentUnavailableError("El copiloto cortó sin terminar el pedido."));
    })
    // Antes de `done`, el error es del pedido; después, solo se pierde lo tardío.
    .catch((e) => (done ? undefined : rejectDone(e)))
    .finally(() => h.onClose?.());
  return doneP;
}
