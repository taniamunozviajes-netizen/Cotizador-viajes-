/**
 * Cliente HTTP de OpenRouter (Kimi K2) para la capa de IA que EXPLICA (Fase F2).
 *
 * Sin SDK: un `fetch` con timeout (AbortController). Solo server (usa la key). Si no
 * hay key o `useMock`, lanza / devuelve mock → el orquestador `explain` cae al
 * fallback determinista. La IA nunca calcula precios ni scores.
 */

import { openRouterConfig } from "@/lib/config";

/** Timeout por defecto de la llamada al LLM (ms). Acotado. */
const LLM_TIMEOUT_MS = 12_000;
/** Tope de tokens por defecto (afinado para la narración corta de `explain`). */
const LLM_MAX_TOKENS = 220;

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

let lastLlmUsage: LlmUsage | null = null;

export function getLastLlmUsage(): LlmUsage | null {
  return lastLlmUsage;
}

/** Opciones por-llamada. `parseIntent` pide más tokens/tiempo que `explain`. */
export interface OpenRouterOptions {
  /** Tope de tokens de salida. Subilo para JSON estructurado grande (intención). */
  maxTokens?: number;
  /** Timeout en ms de esta llamada. */
  timeoutMs?: number;
  /** Callback para observar el consumo real de tokens. */
  onUsage?: (usage: LlmUsage) => void;
}

/**
 * Llama al chat de OpenRouter con (system, user) y devuelve el texto de la
 * respuesta. Lanza si no hay key, si el HTTP falla, o si se pasa del timeout.
 * Compatible con la firma `LLMCaller` de `explain.ts` (el 3er arg es opcional).
 *
 * IMPORTANTE: `explain` narra en pocas frases (220 tokens alcanzan), pero
 * `parseIntent` devuelve JSON estructurado que en briefs largos/complejos supera
 * ese tope y se TRUNCA → JSON inválido → fallback heurístico. Por eso los llamadores
 * de JSON deben pasar un `maxTokens` más alto.
 */
export async function callOpenRouter(
  system: string,
  user: string,
  opts?: OpenRouterOptions,
): Promise<string> {
  const cfg = openRouterConfig();
  if (cfg.useMock) {
    // Mock determinista para dev/test sin red: devuelve algo que valida (sin números).
    return "La más barata tiene más escalas; la mejor en general es más directa por un poco más.";
  }
  if (!cfg.apiKey) throw new Error("OPENROUTER_API_KEY no configurada");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? LLM_TIMEOUT_MS);
  try {
    const res = await fetch(cfg.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
        "HTTP-Referer": "http://localhost:3000",
        "X-Title": "Cotizador Travel One",
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        max_tokens: opts?.maxTokens ?? LLM_MAX_TOKENS,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`OpenRouter respondió ${res.status}`);
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };
    if (data?.usage) {
      lastLlmUsage = {
        promptTokens: data.usage.prompt_tokens ?? 0,
        completionTokens: data.usage.completion_tokens ?? 0,
        totalTokens: data.usage.total_tokens ?? 0,
      };
      opts?.onUsage?.(lastLlmUsage);
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Respuesta vacía del LLM");
    return content;
  } finally {
    clearTimeout(timer);
  }
}
