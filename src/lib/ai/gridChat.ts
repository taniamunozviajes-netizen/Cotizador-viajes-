/**
 * gridChat — la IA sobre la grilla decide: RESPONDER o DESPLEGAR EL BOT.
 *
 * Reemplaza al botón manual "Profundizar con el bot": ahora la IA, leyendo el pedido
 * del vendedor, elige entre (a) responder/recomendar con los datos de la grilla, o
 * (b) desplegar el bot (research) cuando el pedido pide explorar MÁS ALLÁ de la grilla
 * (ampliar fechas, aeropuertos alternativos, o algo que no está en los datos).
 *
 * Sigue la disciplina del proyecto: la IA PROPONE la acción (JSON validado por Zod);
 * el motor determinista la EJECUTA (el frontend corre la grilla o el bot). Guarda
 * anti-alucinación en las respuestas (solo números del FactSheet). Fallback heurístico
 * determinista si no hay LLM o devuelve algo inválido.
 */

import { z } from "zod";
import type { LLMCaller } from "./explain";
import { validateNumbers } from "./factsheet";
import {
  buildGridFactSheet,
  templateGridExplanation,
  allowedGridNumbers,
  type GridOption,
} from "./explainGrid";

export type GridChatAction = "answer" | "deploy_bot";

export interface GridChatResult {
  action: GridChatAction;
  /** Texto para el hilo: la recomendación (answer) o el anuncio de despliegue (deploy_bot). */
  text: string;
  source: "ai" | "fallback";
}

/** Señales de que el vendedor quiere EXPLORAR más allá de la grilla (fallback determinista). */
const DEPLOY_HINTS =
  /\b(profundiz|explor|todo el mes|mes entero|mes completo|otros? aeropuertos?|aeropuertos? alternativos?|otras? fechas?|ampli|busc[aá] m[aá]s|m[aá]s opciones|algo mejor|no me convence|desplg?eg|desplig|lanz[aá]|corr[eé] el bot|activ[aá] el bot)\b/i;

const llmSchema = z.object({
  action: z.enum(["answer", "deploy_bot"]),
  text: z.string().min(1).max(1200),
});

const SYSTEM_PROMPT = [
  "Sos el asistente de una agencia de viajes argentina, sobre una GRILLA de precios (salida × noches) de un destino.",
  "Elegí UNA acción:",
  "- 'answer': respondé/recomendá con los datos de la grilla (para preguntas que se contestan con lo que ya está).",
  "- 'deploy_bot': desplegá el bot de research cuando el vendedor quiere explorar MÁS ALLÁ de la grilla: ampliar fechas, aeropuertos alternativos, buscar algo más barato en todo el mes, u opciones que no están en los datos.",
  "Respondé SOLO con JSON válido: {\"action\":\"answer|deploy_bot\",\"text\":\"...\"}.",
  "REGLAS:",
  "- Si action='answer': text = recomendación concisa (2-4 frases) usando ÚNICAMENTE los números del FactSheet (precios USD, deltas, escalas, duración, noches, fechas). No inventes números.",
  "- Si action='deploy_bot': text = una frase corta anunciando que vas a desplegar el bot y qué va a explorar (sin cifras nuevas).",
  "- Español rioplatense, sin markdown ni listas.",
].join("\n");

function extractJson(raw: string): unknown {
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s === -1 || e === -1 || e < s) throw new Error("sin json");
  return JSON.parse(raw.slice(s, e + 1));
}

function buildUserPrompt(fsJson: string, message: string): string {
  return [
    "FactSheet de la grilla (únicos datos que podés citar en 'answer'):",
    fsJson,
    "",
    `Pedido del vendedor: "${message.trim()}"`,
    "Decidí la acción y devolvé el JSON.",
  ].join("\n");
}

/**
 * Rutea el chat de la grilla. `message` es el pedido libre del vendedor.
 * Determinista sin `callLLM`. Nunca lanza.
 */
export async function routeGridChat(
  destination: string,
  options: GridOption[],
  message: string,
  callLLM?: LLMCaller,
): Promise<GridChatResult> {
  const fs = buildGridFactSheet(destination, options);

  if (callLLM && fs.cheapest) {
    try {
      const raw = await callLLM(SYSTEM_PROMPT, buildUserPrompt(JSON.stringify(fs), message));
      const parsed = llmSchema.parse(extractJson(raw));
      if (parsed.action === "deploy_bot") {
        return { action: "deploy_bot", text: parsed.text.trim(), source: "ai" };
      }
      // answer: validar que no invente números.
      if (validateNumbers(parsed.text, allowedGridNumbers(fs))) {
        return { action: "answer", text: parsed.text.trim(), source: "ai" };
      }
    } catch {
      // JSON inválido / número inventado / LLM caído → fallback determinista
    }
  }

  // Fallback determinista: heurística de intención + explicación plantilla.
  if (DEPLOY_HINTS.test(message)) {
    return {
      action: "deploy_bot",
      text: "Despliego el bot para explorar más allá de la grilla (ampliar fechas y aeropuertos alternativos)…",
      source: "fallback",
    };
  }
  return { action: "answer", text: templateGridExplanation(fs), source: "fallback" };
}
