/**
 * Cliente HTTP de OpenRouter (Kimi K2) para la capa de IA que EXPLICA (Fase F2).
 *
 * Sin SDK: un `fetch` con timeout (AbortController). Solo server (usa la key). Si no
 * hay key o `useMock`, lanza / devuelve mock → el orquestador `explain` cae al
 * fallback determinista. La IA nunca calcula precios ni scores.
 */

import { openRouterConfig } from "@/lib/config";

/** Timeout de la llamada al LLM (ms). Fuera del hot-path igual, pero acotado. */
const LLM_TIMEOUT_MS = 12_000;

/**
 * Llama al chat de OpenRouter con (system, user) y devuelve el texto de la
 * respuesta. Lanza si no hay key, si el HTTP falla, o si se pasa del timeout.
 * Compatible con la firma `LLMCaller` de `explain.ts`.
 */
export async function callOpenRouter(system: string, user: string): Promise<string> {
  const cfg = openRouterConfig();
  if (cfg.useMock) {
    // Mock determinista para dev/test sin red: devuelve algo que valida (sin números).
    return "La más barata tiene más escalas; la mejor en general es más directa por un poco más.";
  }
  if (!cfg.apiKey) throw new Error("OPENROUTER_API_KEY no configurada");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(cfg.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        max_tokens: 220,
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
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Respuesta vacía del LLM");
    return content;
  } finally {
    clearTimeout(timer);
  }
}
