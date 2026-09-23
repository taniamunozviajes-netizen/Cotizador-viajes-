/**
 * chooseNextMove — la IA elige la PRÓXIMA palanca del research (Fase 3).
 *
 * El director le pasa un resumen SIN PRECIOS (qué palancas quedan, qué corrió y si
 * mejoró, presupuesto restante) y la IA elige la siguiente palanca a probar, o "stop".
 * Barandas duras (las aplica el director, no la IA): solo puede elegir palancas
 * PREDEFINIDAS; el presupuesto sigue cortando; el precio/ranking son deterministas.
 * La IA acá NO ve ni produce números de precio: solo razona sobre palancas.
 *
 * Mismo patrón: LLM primario (JSON validado) → fallback determinista (primera palanca
 * disponible en orden de ladder). `callLLM` inyectable → testeable sin red.
 */

import { z } from "zod";
import type { LLMCaller } from "./explain";
import { extractJson } from "./parseBrief";
import type {
  NextMoveContext,
  NextMoveDecision,
  ResearchLever,
} from "@/lib/quote/researchDirector";

/** Qué hace cada palanca (para que la IA elija con criterio, sin ver precios). */
const LEVER_HELP: Record<ResearchLever, string> = {
  baseline: "búsqueda base de cada destino (ya suele correrse primero)",
  "pos-sweep": "reintenta con otro punto de venta (región de tarifas)",
  "widen-dates": "amplía la ventana de fechas y el rango de noches",
  "alt-airports": "suma aeropuertos de origen vecinos (misma ciudad)",
  "relax-filters": "afloja filtros blandos (nocturno, autoconexión, escala larga)",
};

const SYSTEM_PROMPT = [
  "Sos el estratega de un buscador de vuelos de una agencia. Elegís la PRÓXIMA palanca de exploración.",
  "NO ves precios: decidís por qué palanca puede mejorar los resultados según lo ya intentado y el presupuesto restante.",
  "Respondé SOLO JSON válido, sin markdown: {\"lever\":\"widen-dates\",\"rationale\":\"...\"}",
  "REGLAS:",
  "- 'lever' DEBE ser exactamente uno de los códigos de availableLevers, o \"stop\" para dejar de explorar.",
  "- Elegí \"stop\" si el presupuesto está casi agotado o las últimas palancas no mejoraron nada.",
  "- 'rationale': UNA frase corta en español explicando por qué (sin inventar números).",
].join("\n");

function buildUserPrompt(ctx: NextMoveContext): string {
  const avail = ctx.availableLevers.map((l) => `${l} (${LEVER_HELP[l]})`).join("; ");
  const hist = ctx.history
    .map((h) => `${h.strategy}: ${h.improved ? "mejoró" : "sin mejora"}, ${h.foundConfirmed} confirmados`)
    .join(" | ");
  return [
    `Destinos: ${ctx.destinations.join(", ") || "(varios)"}`,
    `Ya intentado: ${hist || "(nada aún)"}`,
    `Palancas disponibles: ${avail}`,
    `Presupuesto restante: llamadas ${(ctx.budget.callsLeftFrac * 100).toFixed(0)}%, tiempo ${(ctx.budget.timeLeftFrac * 100).toFixed(0)}%`,
    "Elegí la próxima palanca (o stop).",
  ].join("\n");
}

const schema = z.object({
  lever: z.string(),
  rationale: z.string().optional(),
});

/**
 * Decide la próxima palanca. Con `callLLM` intenta el LLM (JSON validado y palanca
 * dentro de las disponibles); si falla o elige algo inválido, cae a la primera
 * disponible en orden de ladder (fallback determinista). Nunca lanza.
 */
export async function chooseNextLever(
  ctx: NextMoveContext,
  callLLM?: LLMCaller,
): Promise<NextMoveDecision> {
  const fallback: NextMoveDecision = {
    lever: ctx.availableLevers[0] ?? "stop",
    rationale: "Sin IA: sigo el orden determinista de palancas.",
    source: "fallback",
  };
  if (!callLLM || ctx.availableLevers.length === 0) return fallback;
  try {
    const raw = await callLLM(SYSTEM_PROMPT, buildUserPrompt(ctx));
    const parsed = schema.parse(extractJson(raw));
    const lever = parsed.lever.trim();
    if (lever === "stop") {
      return { lever: "stop", rationale: parsed.rationale, source: "ai" };
    }
    if ((ctx.availableLevers as string[]).includes(lever)) {
      return { lever: lever as ResearchLever, rationale: parsed.rationale, source: "ai" };
    }
    // Palanca inventada / no disponible → baranda: fallback determinista.
    return fallback;
  } catch {
    return fallback;
  }
}

/** Fábrica del `chooseNext` del director, respaldado por el LLM. */
export function makeChooseNextLever(callLLM?: LLMCaller) {
  return (ctx: NextMoveContext) => chooseNextLever(ctx, callLLM);
}
