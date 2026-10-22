/**
 * Log por turno de IA (H12): una línea JSON por pedido a un endpoint de IA, con lo
 * necesario para medir el costo y elegir modelo con datos.
 *
 *   {"at":"…","requestId":"…","route":"ai/grid-chat","model":"moonshotai/kimi-k2",
 *    "calls":1,"promptTokens":812,"completionTokens":96,"costUsd":0.0004,
 *    "latencyMs":2310,"llmMs":2290,"outcome":"ai","error":null}
 *
 * Va a `.metrics/ai-turns.jsonl` (bajo `DATA_DIR`, gitignoreado) y también al logger
 * estructurado (`ai.turn`). Best-effort: si el disco falla, el turno no se rompe.
 *
 * El consumo sale de CADA llamada (`callOpenRouterWithUsage`), no del global viejo:
 * dos turnos concurrentes no se mezclan.
 */

import fs from "node:fs";
import path from "node:path";
import { dataPath } from "@/lib/dataDir";
import type { Logger } from "@/lib/log";
import { callOpenRouterWithUsage, type LlmCallUsage, type OpenRouterOptions } from "./openrouter";

export interface AiTurnRecord {
  /** ISO del fin del turno. */
  at: string;
  requestId: string;
  /** Endpoint lógico ("ai/grid-chat", "ai/parse-intent"…): la ruta del copiloto. */
  route: string;
  /** Modelo(s) que respondieron; null si no hubo llamada al LLM. */
  model: string | null;
  /** Llamadas al LLM del turno (reintentos incluidos). */
  calls: number;
  promptTokens: number;
  completionTokens: number;
  /** Suma del costo informado por OpenRouter; null si ninguna llamada lo informó. */
  costUsd: number | null;
  /** Duración total del turno (ms). */
  latencyMs: number;
  /** Tiempo dentro del LLM (ms). */
  llmMs: number;
  /** De dónde salió la respuesta: "ai", "fallback", "heuristic"… (lo que diga el endpoint). */
  outcome: string | null;
  /** Primer error de una llamada al LLM, o el del turno. */
  error: string | null;
  /** Agente (Fase 3): contabilidad completa del pedido. Ausente en los endpoints de una llamada. */
  agent?: AgentTurnAccounting;
}

/** Lo que gastó y hizo un turno del agente (tools, proveedores, tope). */
export interface AgentTurnAccounting {
  /** Tope del pedido (US$). */
  budgetUsd: number;
  /** Gasto en proveedores (estimado por las tools). */
  providerUsd: number;
  /** IA + proveedores. */
  totalUsd: number;
  iterations: number;
  /**
   * Cada tool: costo, tiempo, error y, para comprobar después, los parámetros legibles
   * (ruta, fechas, fuentes, filtros) y el resumen de lo que trajo por fuente. Sin datos
   * sensibles: no hay pasajeros por nombre ni nada del cliente en una búsqueda.
   */
  tools: { name: string; ok: boolean; costUsd: number; ms: number; error?: string; params?: string[]; results?: string }[];
  /** La guarda numérica: pasó, pasó al reintentar o cayó al fallback. */
  guard: "ok" | "retry" | "fallback" | "n/a";
  /** Números que la guarda rechazó en los borradores (para afinarla con datos). */
  guardUnsupported?: number[];
  /** Un plan que superaba el tope y quedó para confirmar. */
  blockedPlanUsd?: number;
  pending: number;
  asked: boolean;
}

type Caller = (system: string, user: string) => Promise<string>;

export interface AiTurnOptions {
  /** Destino de la línea (tests). Default: append a `.metrics/ai-turns.jsonl`. */
  sink?: (line: string) => void;
  now?: () => number;
  /** Llamada real al LLM (inyectable en tests). */
  call?: typeof callOpenRouterWithUsage;
  /** Señal del request: corta las llamadas al LLM si el cliente cancela. */
  signal?: AbortSignal;
  log?: Logger;
}

export interface AiTurn {
  /** Caller compatible con `LLMCaller` que registra el consumo de cada llamada. */
  llm(opts?: Omit<OpenRouterOptions, "signal" | "onUsage">): Caller;
  /** Registra una llamada hecha por fuera de `llm()` (el loop de tool calling del agente). */
  record(usage: LlmCallUsage | null, error?: unknown): void;
  /** Cierra el turno y escribe la línea. Idempotente. */
  finish(fields?: { outcome?: string | null; error?: unknown; agent?: AgentTurnAccounting }): AiTurnRecord;
}

export const AI_TURNS_FILE = (): string => dataPath(".metrics", "ai-turns.jsonl");

function fileSink(line: string): void {
  try {
    const file = AI_TURNS_FILE();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line + "\n", "utf8");
  } catch {
    /* best-effort */
  }
}

function errText(e: unknown): string {
  if (e instanceof Error) return e.name === "AbortError" ? "aborted" : e.message.slice(0, 200);
  return String(e).slice(0, 200);
}

/** Empieza a medir un turno de IA. */
export function startAiTurn(requestId: string, route: string, options: AiTurnOptions = {}): AiTurn {
  const now = options.now ?? Date.now;
  const call = options.call ?? callOpenRouterWithUsage;
  const started = now();
  const usages: LlmCallUsage[] = [];
  let attempts = 0;
  let firstError: string | null = null;
  let done: AiTurnRecord | null = null;

  return {
    llm(opts) {
      return async (system, user) => {
        attempts++;
        try {
          const r = await call(system, user, { ...opts, signal: options.signal });
          usages.push(r.usage);
          return r.text;
        } catch (e) {
          firstError ??= errText(e);
          throw e;
        }
      };
    },
    record(usage, error) {
      attempts++;
      if (usage) usages.push(usage);
      if (error !== undefined) firstError ??= errText(error);
    },
    finish(fields = {}) {
      if (done) return done;
      const models = [...new Set(usages.map((u) => u.model))];
      const costs = usages.map((u) => u.costUsd).filter((c): c is number => typeof c === "number");
      done = {
        at: new Date().toISOString(),
        requestId,
        route,
        model: models.length ? models.join(",") : null,
        calls: attempts,
        promptTokens: usages.reduce((a, u) => a + u.promptTokens, 0),
        completionTokens: usages.reduce((a, u) => a + u.completionTokens, 0),
        costUsd: costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : null,
        latencyMs: now() - started,
        llmMs: usages.reduce((a, u) => a + u.latencyMs, 0),
        outcome: fields.outcome ?? null,
        error: fields.error !== undefined && fields.error !== null ? errText(fields.error) : firstError,
        ...(fields.agent ? { agent: fields.agent } : {}),
      };
      const line = JSON.stringify(done);
      (options.sink ?? fileSink)(line);
      options.log?.info("ai.turn", { ...done });
      return done;
    },
  };
}

/** Lo mínimo del `RequestContext` que necesita un turno. */
export interface TurnContext {
  requestId: string;
  route: string;
  signal?: AbortSignal;
  log?: Logger;
}

/**
 * Corre un turno de IA midiéndolo: `fn` recibe el turno (para usar `turn.llm()` como
 * caller) y su resultado, si trae `source`, queda como `outcome` de la línea.
 */
export async function runAiTurn<T>(
  rc: TurnContext,
  fn: (turn: AiTurn) => Promise<T>,
  options: Omit<AiTurnOptions, "signal" | "log"> = {},
): Promise<T> {
  const turn = startAiTurn(rc.requestId, rc.route, { ...options, signal: rc.signal, log: rc.log });
  try {
    const result = await fn(turn);
    const source = (result as { source?: unknown } | null)?.source;
    turn.finish({ outcome: typeof source === "string" ? source : null });
    return result;
  } catch (e) {
    turn.finish({ error: e });
    throw e;
  }
}
