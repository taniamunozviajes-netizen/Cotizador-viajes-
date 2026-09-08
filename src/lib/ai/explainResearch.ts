/**
 * explainResearch — narrativa IA de la comparación POR DESTINO (Fase 2).
 *
 * Igual disciplina que `explain.ts` (IA en los bordes + guarda anti-alucinación),
 * pero orientada al research: compara los CAMPEONES de cada destino, nombrándolos.
 * La IA solo narra el trade-off; los números salen de un FactSheet CERRADO y se
 * VALIDAN (si el texto cita un número que no está, se cae al fallback determinista).
 *
 * PURO respecto de la red: el LLM entra por parámetro (`callLLM`). Testeable.
 */

import { durationLabel, validateNumbers } from "./factsheet";
import type { LLMCaller } from "./explain";

/** Un campeón compacto (lo que el cliente manda / el pool produce). */
export interface ChampionInput {
  destination: string;
  priceUsd: number;
  stops: number;
  durationMinutes: number | null;
  confidence?: "estimated" | "confirmed" | null;
}

export interface ResearchFactPick {
  destination: string;
  priceUsd: number;
  deltaVsCheapestUsd: number;
  stops: number;
  durationMinutes: number | null;
  confidence: "estimated" | "confirmed" | null;
}

export interface ResearchFactSheet {
  currency: "USD";
  destinationsCount: number;
  /** Campeones ordenados por precio USD ascendente. */
  picks: ResearchFactPick[];
  cheapest: ResearchFactPick | null;
}

export type ExplanationSource = "ai" | "fallback" | "empty";

/** Arma el FactSheet cerrado del research (deltas vs el destino más barato). PURO. */
export function buildResearchFactSheet(champions: ChampionInput[]): ResearchFactSheet {
  const sorted = [...champions].sort((a, b) => a.priceUsd - b.priceUsd);
  const cheapestUsd = sorted.length ? Math.round(sorted[0].priceUsd) : 0;
  const picks: ResearchFactPick[] = sorted.map((c) => ({
    destination: c.destination,
    priceUsd: Math.round(c.priceUsd),
    deltaVsCheapestUsd: Math.round(c.priceUsd) - cheapestUsd,
    stops: c.stops,
    durationMinutes: c.durationMinutes,
    confidence: c.confidence ?? null,
  }));
  return { currency: "USD", destinationsCount: picks.length, picks, cheapest: picks[0] ?? null };
}

function stopsLabel(stops: number): string {
  return stops === 0 ? "directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}
function confLabel(c: ResearchFactPick["confidence"]): string {
  return c === "confirmed" ? "confirmado" : c === "estimated" ? "estimado" : "";
}

/** Explicación DETERMINISTA (fallback). Nombra destinos y expone el delta en USD. */
export function templateResearchExplanation(fs: ResearchFactSheet): string {
  const cheap = fs.cheapest;
  if (!cheap) return "No hay combinaciones confirmadas para comparar.";
  const head = `El destino más barato es ${cheap.destination}: US$${cheap.priceUsd} (${stopsLabel(cheap.stops)}${
    cheap.durationMinutes ? `, ${durationLabel(cheap.durationMinutes)}` : ""
  }${confLabel(cheap.confidence) ? `, ${confLabel(cheap.confidence)}` : ""}).`;
  const rest = fs.picks
    .slice(1)
    .map((p) =>
      p.deltaVsCheapestUsd > 0
        ? `${p.destination} cuesta US$${p.deltaVsCheapestUsd} más (US$${p.priceUsd})`
        : `${p.destination} US$${p.priceUsd}`,
    );
  if (rest.length === 0) return head;
  return `${head} ${rest.join("; ")}.`;
}

/** Enteros que la IA PUEDE mencionar (precios, deltas, escalas, duración, conteos). */
export function allowedResearchNumbers(fs: ResearchFactSheet): Set<number> {
  const allow = new Set<number>();
  for (let i = 0; i <= Math.max(4, fs.destinationsCount); i++) allow.add(i);
  for (const p of fs.picks) {
    allow.add(p.priceUsd);
    allow.add(p.deltaVsCheapestUsd);
    allow.add(p.stops);
    if (typeof p.durationMinutes === "number") {
      allow.add(p.durationMinutes);
      allow.add(Math.floor(p.durationMinutes / 60));
      allow.add(p.durationMinutes % 60);
    }
  }
  return allow;
}

const SYSTEM_PROMPT = [
  "Sos un asistente de una agencia de viajes argentina.",
  "Compará, en 1 o 2 frases en español rioplatense, los destinos del research para el vendedor.",
  "REGLAS ESTRICTAS:",
  "- Nombrá los destinos por su código (ej. BCN, MAD).",
  "- Usá ÚNICAMENTE los números del FactSheet (precios USD, deltas, escalas, duración). No inventes.",
  "- No menciones fechas ni horarios.",
  "- Distinguí 'confirmado' (vendible) de 'estimado' si aparece.",
  "- Conciso, sin markdown ni listas.",
].join("\n");

function buildUserPrompt(fs: ResearchFactSheet): string {
  return [
    "FactSheet (únicos datos que podés citar):",
    JSON.stringify(fs),
    "",
    "Decí qué destino conviene y el trade-off vs los otros (ej. 'BCN es el más barato; MAD cuesta US$X más pero es directo').",
  ].join("\n");
}

/**
 * Narra la comparación del research. Sin `callLLM` (o si falla/valida mal) devuelve el
 * fallback determinista. `source` indica de dónde salió el texto.
 */
export async function explainResearch(
  champions: ChampionInput[],
  callLLM?: LLMCaller,
): Promise<{ text: string; source: ExplanationSource; factSheet: ResearchFactSheet }> {
  const factSheet = buildResearchFactSheet(champions);
  if (!factSheet.cheapest) {
    return { text: templateResearchExplanation(factSheet), source: "empty", factSheet };
  }
  const fallback = templateResearchExplanation(factSheet);
  if (!callLLM) return { text: fallback, source: "fallback", factSheet };
  try {
    const raw = (await callLLM(SYSTEM_PROMPT, buildUserPrompt(factSheet))).trim();
    if (raw && validateNumbers(raw, allowedResearchNumbers(factSheet))) {
      return { text: raw, source: "ai", factSheet };
    }
  } catch {
    // LLM caído / timeout / número inventado → fallback
  }
  return { text: fallback, source: "fallback", factSheet };
}
