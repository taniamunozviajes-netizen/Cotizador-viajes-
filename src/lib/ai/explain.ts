/**
 * Explicación de rankings por IA (Fase F2) — con validación anti-alucinación.
 *
 * Flujo: RankingResult → FactSheet cerrado → prompt → LLM → guarda numérica. Si el
 * LLM falla, no hay key, o el texto contiene un número que NO está en el FactSheet,
 * se cae a la explicación DETERMINISTA por plantilla (siempre correcta). Nunca se
 * muestra un número inventado.
 *
 * El LLM entra por parámetro (`callLLM`) → testeable sin red. La IA solo EXPLICA;
 * el cálculo (precios, ranking) es del sistema determinista.
 */

import type { RankingResult } from "@/lib/scoring/types";
import {
  allowedNumbers,
  buildFactSheet,
  templateExplanation,
  validateNumbers,
  type FactSheet,
} from "./factsheet";

export type ExplanationSource = "ai" | "fallback" | "empty";

export interface Explanation {
  text: string;
  source: ExplanationSource;
  factSheet: FactSheet;
}

/** Función que llama al LLM: recibe (system, user) y devuelve el texto, o lanza. */
export type LLMCaller = (system: string, user: string) => Promise<string>;

const SYSTEM_PROMPT = [
  "Sos un asistente de una agencia de viajes argentina.",
  "Explicás al vendedor, en 1 o 2 frases en español rioplatense, qué opción de vuelo conviene y por qué.",
  "REGLAS ESTRICTAS:",
  "- Usá ÚNICAMENTE los números que aparecen en el FactSheet (precios, deltas, escalas, duración). No inventes ni estimes ningún número.",
  "- No menciones fechas ni horarios (no están en el FactSheet).",
  "- Distinguí 'confirmado' (precio vendible) de 'estimado' (referencia) si aparece.",
  "- Sé conciso y concreto. No uses markdown ni listas.",
].join("\n");

/** Arma el mensaje de usuario con el FactSheet cerrado. */
export function buildUserPrompt(fs: FactSheet, question?: string): string {
  return [
    "FactSheet (únicos datos que podés citar):",
    JSON.stringify(fs),
    "",
    question
      ? `Pregunta del vendedor: "${question}". Respondé en 1 o 2 frases basándote estrictamente en los datos del FactSheet.`
      : "Explicá brevemente cuál conviene y el trade-off (ej. 'la más barata tiene 1 escala; por USD X más hay una directa').",
  ].join("\n");
}

/**
 * Genera la explicación. Si `callLLM` no se pasa o falla/valida mal, devuelve el
 * fallback determinista. `source` indica de dónde salió el texto.
 */
export async function explain(
  ranking: RankingResult,
  callLLM?: LLMCaller,
  question?: string,
): Promise<Explanation> {
  const factSheet = buildFactSheet(ranking);

  if (!factSheet.cheapest) {
    return { text: templateExplanation(factSheet), source: "empty", factSheet };
  }

  const fallback = templateExplanation(factSheet);
  if (!callLLM) return { text: fallback, source: "fallback", factSheet };

  try {
    const raw = (await callLLM(SYSTEM_PROMPT, buildUserPrompt(factSheet, question))).trim();
    if (raw && validateNumbers(raw, allowedNumbers(factSheet))) {
      return { text: raw, source: "ai", factSheet };
    }
  } catch {
    // LLM caído / timeout → fallback
  }
  return { text: fallback, source: "fallback", factSheet };
}
