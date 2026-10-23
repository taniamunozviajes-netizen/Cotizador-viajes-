/**
 * El modelo del agente: UNA llamada de chat con tools en el formato estándar de
 * OpenAI (el que OpenRouter traduce para cualquier proveedor). El orquestador solo
 * conoce `ChatModel`; así el banco corre con un modelo grabado (sin red) y el script
 * de eval con cualquier id de OpenRouter, sin tocar el loop.
 */

import { openRouterConfig } from "@/lib/config";
import { usageFromResponse, type LlmCallUsage } from "@/lib/ai/openrouter";
import type { JsonSchema } from "./jsonSchema";

export interface ToolCall {
  id: string;
  name: string;
  /** Argumentos en JSON tal como los mandó el modelo (pueden venir rotos). */
  arguments: string;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; name: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
  maxTokens?: number;
  /** "none": el modelo tiene que contestar con texto (último paso, reintento de la guarda). */
  toolChoice?: "auto" | "none";
}

export interface ChatResponse {
  content: string | null;
  toolCalls: ToolCall[];
  usage: LlmCallUsage;
}

export type ChatModel = (req: ChatRequest) => Promise<ChatResponse>;

/** El modelo del agente: OPENROUTER_AGENT_MODEL, o el de la IA que explica. */
export function agentModelId(): string {
  if (isMockAgentModel()) return "mock";
  return process.env.OPENROUTER_AGENT_MODEL?.trim() || openRouterConfig().model;
}

/** `COPILOT_AGENT_MODEL=mock`: el modelo simulado de `mockModel.ts` (solo para probar la UI en local). */
export function isMockAgentModel(): boolean {
  return process.env.COPILOT_AGENT_MODEL?.trim() === "mock" && process.env.NODE_ENV !== "production";
}

/**
 * Caché de prompt de Anthropic (vía OpenRouter): las tools + el prompt del sistema (~10 k tokens)
 * y el primer pedido del turno (estado + mensaje) se repiten en cada llamada del loop; con
 * `cache_control` se cobran al 10 % desde la segunda. Los demás proveedores cachean solos o no.
 */
function withCacheBreakpoints(messages: Record<string, unknown>[], model: string): Record<string, unknown>[] {
  if (!model.startsWith("anthropic/")) return messages;
  const firstUser = messages.findIndex((m) => m.role === "user");
  return messages.map((m, i) =>
    (m.role === "system" || i === firstUser) && typeof m.content === "string"
      ? { ...m, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] }
      : m,
  );
}

function toWire(m: ChatMessage): Record<string, unknown> {
  if (m.role === "assistant") {
    return {
      role: "assistant",
      content: m.content ?? "",
      ...(m.tool_calls?.length
        ? { tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) }
        : {}),
    };
  }
  if (m.role === "tool") return { role: "tool", tool_call_id: m.tool_call_id, name: m.name, content: m.content };
  return m;
}

interface WireResponse {
  model?: string;
  error?: { message?: string };
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
  usage?: Record<string, unknown>;
}

export interface OpenRouterChatOptions {
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  /** Timeout de CADA llamada (ms). El del turno lo pone el orquestador. */
  timeoutMs?: number;
  temperature?: number;
}

/** `ChatModel` de OpenRouter. Lanza si no hay key, si el HTTP falla o si se aborta. */
export function openRouterChatModel(opts: OpenRouterChatOptions = {}): ChatModel {
  const cfg = openRouterConfig();
  const model = opts.model ?? agentModelId();
  const apiKey = opts.apiKey ?? cfg.apiKey;
  const baseUrl = opts.baseUrl ?? cfg.baseUrl;
  return async (req) => {
    if (!apiKey) throw new Error("OPENROUTER_API_KEY no configurada");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 45_000);
    const onAbort = () => ctrl.abort();
    if (req.signal?.aborted) ctrl.abort();
    else req.signal?.addEventListener("abort", onAbort, { once: true });
    const started = Date.now();
    try {
      const res = await fetch(baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "Cotizador Travel One",
        },
        body: JSON.stringify({
          model,
          temperature: opts.temperature ?? 0.2,
          max_tokens: req.maxTokens ?? 2000,
          messages: withCacheBreakpoints(req.messages.map(toWire), model),
          tools: req.tools.map((t) => ({ type: "function", function: t })),
          tool_choice: req.toolChoice ?? "auto",
          usage: { include: true },
        }),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as WireResponse;
      if (!res.ok) throw new Error(`OpenRouter respondió ${res.status}${data.error?.message ? `: ${data.error.message.slice(0, 160)}` : ""}`);
      const usage = usageFromResponse(data, model, Date.now() - started);
      const msg = data.choices?.[0]?.message;
      const toolCalls: ToolCall[] = (msg?.tool_calls ?? [])
        .filter((c) => c.function?.name)
        .map((c, i) => ({ id: c.id || `call_${i}`, name: c.function!.name!, arguments: c.function?.arguments ?? "{}" }));
      return { content: msg?.content ?? null, toolCalls, usage };
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
    }
  };
}
