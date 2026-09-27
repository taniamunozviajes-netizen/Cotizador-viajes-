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
  /** true si el motor marcó este destino como oportunidad (precio anómalo bajo). */
  opportunity?: boolean;
}

export interface ResearchFactPick {
  destination: string;
  priceUsd: number;
  deltaVsCheapestUsd: number;
  stops: number;
  durationMinutes: number | null;
  confidence: "estimated" | "confirmed" | null;
  /** Oportunidad detectada por el motor (determinista). La IA solo la comunica. */
  opportunity: boolean;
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
    opportunity: c.opportunity ?? false,
  }));
  return { currency: "USD", destinationsCount: picks.length, picks, cheapest: picks[0] ?? null };
}

function stopsLabel(stops: number): string {
  return stops === 0 ? "directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}
function confLabel(c: ResearchFactPick["confidence"]): string {
  return c === "confirmed" ? "confirmado" : c === "estimated" ? "estimado" : "";
}

/**
 * Explicación DETERMINISTA (fallback). Recomienda por precio, expone el delta USD de
 * los otros destinos y, si alguno es MÁS RÁPIDO que el más barato, lo señala como
 * alternativa (trade-off precio vs horas de vuelo). Solo usa números del FactSheet.
 */
export function templateResearchExplanation(fs: ResearchFactSheet): string {
  const cheap = fs.cheapest;
  if (!cheap) return "No hay combinaciones confirmadas para comparar.";
  const head = `Por precio conviene ${cheap.destination}: US$${cheap.priceUsd} (${stopsLabel(cheap.stops)}${
    cheap.durationMinutes ? `, ${durationLabel(cheap.durationMinutes)}` : ""
  }${confLabel(cheap.confidence) ? `, ${confLabel(cheap.confidence)}` : ""}) — es el más barato.`;
  const rest = fs.picks
    .slice(1)
    .map((p) =>
      p.deltaVsCheapestUsd > 0
        ? `${p.destination} cuesta US$${p.deltaVsCheapestUsd} más (US$${p.priceUsd})`
        : `${p.destination} US$${p.priceUsd}`,
    );

  // Alternativa por tiempo: el destino MÁS RÁPIDO si le gana al más barato por ≥1h.
  let tradeoff = "";
  if (typeof cheap.durationMinutes === "number") {
    const faster = fs.picks
      .slice(1)
      .filter((p) => typeof p.durationMinutes === "number" && p.durationMinutes! <= cheap.durationMinutes! - 60)
      .sort((a, b) => (a.durationMinutes! - b.durationMinutes!))[0];
    if (faster) {
      tradeoff = ` Si preferís menos horas de vuelo, ${faster.destination} es más rápido (${durationLabel(faster.durationMinutes)}) por US$${faster.deltaVsCheapestUsd} más.`;
    }
  }

  // Oportunidad: destinos marcados por el motor (precio anómalo bajo vs. el resto).
  const opps = fs.picks.filter((p) => p.opportunity).map((p) => p.destination);
  const oppNote = opps.length
    ? ` ★ Oportunidad: ${opps.join(", ")} ${opps.length === 1 ? "tiene" : "tienen"} un precio anormalmente bajo para esta comparación.`
    : "";

  const body = rest.length ? `${head} ${rest.join("; ")}.` : head;
  return `${body}${tradeoff}${oppNote}`;
}

/** Enteros que la IA PUEDE mencionar (precios, deltas, escalas, duración, conteos). */
export function allowedResearchNumbers(fs: ResearchFactSheet): Set<number> {
  const allow = new Set<number>();
  for (let i = 0; i <= Math.max(4, fs.destinationsCount); i++) allow.add(i);
  const durationsMin: number[] = [];
  for (const p of fs.picks) {
    allow.add(p.priceUsd);
    allow.add(p.deltaVsCheapestUsd);
    // "casi 400" por un delta de 392: redondeos a decena y centena, no números nuevos.
    allow.add(Math.round(p.deltaVsCheapestUsd / 10) * 10);
    allow.add(Math.round(p.deltaVsCheapestUsd / 100) * 100);
    allow.add(p.stops);
    if (typeof p.durationMinutes === "number") {
      allow.add(p.durationMinutes);
      // Horas redondeadas hacia abajo/normal/arriba: la IA suele decir "~19h" o "18 horas".
      allow.add(Math.floor(p.durationMinutes / 60));
      allow.add(Math.round(p.durationMinutes / 60));
      allow.add(Math.ceil(p.durationMinutes / 60));
      allow.add(p.durationMinutes % 60);
      durationsMin.push(p.durationMinutes);
    }
  }
  // Diferencias de duración entre destinos (en horas): "BCN te ahorra ~2 horas".
  for (let i = 0; i < durationsMin.length; i++) {
    for (let j = i + 1; j < durationsMin.length; j++) {
      const diffMin = Math.abs(durationsMin[i] - durationsMin[j]);
      allow.add(diffMin); // "166 minutos más"
      const diffH = diffMin / 60;
      allow.add(Math.floor(diffH));
      allow.add(Math.round(diffH));
      allow.add(Math.ceil(diffH));
    }
  }
  return allow;
}

const SYSTEM_PROMPT = [
  "Sos un asistente de una agencia de viajes argentina.",
  "Recomendá al vendedor, en 2 a 4 frases en español rioplatense, qué destino/opción le conviene y por qué.",
  "REGLAS ESTRICTAS:",
  "- Nombrá los destinos por su código (ej. BCN, MAD).",
  "- Usá ÚNICAMENTE los números del FactSheet (precios USD, deltas, escalas, duración). No inventes ni calcules números nuevos.",
  "- No menciones fechas ni horarios.",
  "- Distinguí 'confirmado' (vendible) de 'estimado' si aparece.",
  "- Si un destino tiene opportunity=true, podés señalarlo como una OPORTUNIDAD (precio anormalmente bajo); es un flag del sistema, no un número que debas calcular.",
  "- Si el vendedor hace una pregunta puntual, respondéla directamente con esos datos.",
  "- Conciso y accionable, sin markdown ni listas.",
].join("\n");

function buildUserPrompt(fs: ResearchFactSheet, question?: string): string {
  const ask = question?.trim()
    ? `Pregunta del vendedor: "${question.trim()}"\nRespondé esa pregunta recomendando qué conviene y el trade-off vs los otros, usando SOLO los números del FactSheet.`
    : "Recomendá qué destino conviene y el trade-off vs los otros (ej. 'BCN es el más barato; MAD cuesta US$X más pero es directo').";
  return [
    "FactSheet (únicos datos que podés citar):",
    JSON.stringify(fs),
    "",
    ask,
  ].join("\n");
}

/**
 * Narra/recomienda sobre la comparación del research. `question` (opcional) es el
 * pedido libre del vendedor en el chat ("¿qué me conviene?", "por qué MAD"): la IA
 * lo responde usando SOLO los números del FactSheet. Sin `callLLM` (o si falla/valida
 * mal) devuelve el fallback determinista. `source` indica de dónde salió el texto.
 */
export async function explainResearch(
  champions: ChampionInput[],
  callLLM?: LLMCaller,
  question?: string,
): Promise<{ text: string; source: ExplanationSource; factSheet: ResearchFactSheet }> {
  const factSheet = buildResearchFactSheet(champions);
  if (!factSheet.cheapest) {
    return { text: templateResearchExplanation(factSheet), source: "empty", factSheet };
  }
  const fallback = templateResearchExplanation(factSheet);
  if (!callLLM) return { text: fallback, source: "fallback", factSheet };
  try {
    const raw = (await callLLM(SYSTEM_PROMPT, buildUserPrompt(factSheet, question))).trim();
    if (raw && validateNumbers(raw, allowedResearchNumbers(factSheet))) {
      return { text: raw, source: "ai", factSheet };
    }
  } catch {
    // LLM caído / timeout / número inventado → fallback
  }
  return { text: fallback, source: "fallback", factSheet };
}
