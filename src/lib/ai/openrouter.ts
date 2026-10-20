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

/** Consumo de UNA llamada (no global: dos requests concurrentes no se pisan). */
export interface LlmCallUsage extends LlmUsage {
  /** Modelo que respondió (el que informa OpenRouter, o el configurado). */
  model: string;
  /** Costo en US$ que informa OpenRouter (`usage.cost`); null si no lo informó. */
  costUsd: number | null;
  /** Latencia de la llamada en ms (incluye red). */
  latencyMs: number;
}

export interface LlmCallResult {
  text: string;
  usage: LlmCallUsage;
}

/** Opciones por-llamada. `parseIntent` pide más tokens/tiempo que `explain`. */
export interface OpenRouterOptions {
  /** Tope de tokens de salida. Subilo para JSON estructurado grande (intención). */
  maxTokens?: number;
  /** Timeout en ms de esta llamada. */
  timeoutMs?: number;
  /** Corta la llamada cuando el cliente cancela (el `signal` del request). */
  signal?: AbortSignal;
  /** Callback para observar el consumo real de ESTA llamada (también si falla con usage). */
  onUsage?: (usage: LlmCallUsage) => void;
}

/** Lee el `usage` de la respuesta de OpenRouter (tolerante a campos ausentes). */
export function usageFromResponse(
  data: { model?: unknown; usage?: Record<string, unknown> } | null | undefined,
  fallbackModel: string,
  latencyMs: number,
): LlmCallUsage {
  const u = data?.usage ?? {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const prompt = n(u.prompt_tokens);
  const completion = n(u.completion_tokens);
  return {
    model: typeof data?.model === "string" && data.model ? data.model : fallbackModel,
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: n(u.total_tokens) || prompt + completion,
    costUsd: typeof u.cost === "number" && Number.isFinite(u.cost) ? u.cost : null,
    latencyMs,
  };
}

/**
 * Llama al chat de OpenRouter con (system, user) y devuelve el texto + el consumo de
 * ESTA llamada. Lanza si no hay key, si el HTTP falla, si se pasa del timeout o si
 * se aborta `signal`.
 */
export async function callOpenRouterWithUsage(
  system: string,
  user: string,
  opts?: OpenRouterOptions,
): Promise<LlmCallResult> {
  const cfg = openRouterConfig();
  if (cfg.useMock) {
    // Mock determinista para dev/test sin red: devuelve algo que valida (sin números).
    const usage: LlmCallUsage = { model: "mock", promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, latencyMs: 0 };
    opts?.onUsage?.(usage);
    return { text: "La más barata tiene más escalas; la mejor en general es más directa por un poco más.", usage };
  }
  if (!cfg.apiKey) throw new Error("OPENROUTER_API_KEY no configurada");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? LLM_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  if (opts?.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  const started = Date.now();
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
        // Pide a OpenRouter el costo real de la llamada (`usage.cost`, en US$).
        usage: { include: true },
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`OpenRouter respondió ${res.status}`);
    const data = (await res.json()) as {
      model?: string;
      choices?: { message?: { content?: string } }[];
      usage?: Record<string, unknown>;
    };
    const usage = usageFromResponse(data, cfg.model, Date.now() - started);
    opts?.onUsage?.(usage);
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Respuesta vacía del LLM");
    return { text: content, usage };
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Igual que `callOpenRouterWithUsage` pero devuelve solo el texto. Compatible con la
 * firma `LLMCaller` de `explain.ts` (el 3er arg es opcional).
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
  return (await callOpenRouterWithUsage(system, user, opts)).text;
}
