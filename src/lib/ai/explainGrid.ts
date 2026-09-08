/**
 * explainGrid — recomendación IA sobre la GRILLA de un destino (salida × noches).
 *
 * Gemela de `explainResearch` pero para el flujo BARATO (grilla determinista de un
 * solo destino): en vez de comparar destinos, recomienda qué COMBINACIÓN de fecha de
 * salida y cantidad de noches conviene. Misma disciplina: la IA solo narra sobre un
 * FactSheet CERRADO y se VALIDA que no invente números; si algo falla, fallback
 * determinista. La IA nunca fija precios ni reserva.
 *
 * PURO respecto de la red: el LLM entra por parámetro (`callLLM`). Testeable.
 */

import { durationLabel, validateNumbers } from "./factsheet";
import type { LLMCaller } from "./explain";

/** Una combinación (salida, noches) de la grilla, ya normalizada a USD. */
export interface GridOption {
  departureDate: string;
  returnDate?: string;
  nights: number;
  priceUsd: number;
  stops: number;
  durationMinutes: number | null;
  confidence?: "estimated" | "confirmed" | null;
}

export interface GridFactPick extends GridOption {
  deltaVsCheapestUsd: number;
}

export interface GridFactSheet {
  currency: "USD";
  destination: string;
  count: number;
  /** Opciones ordenadas por precio USD ascendente. */
  picks: GridFactPick[];
  cheapest: GridFactPick | null;
}

export type ExplanationSource = "ai" | "fallback" | "empty";

/** Arma el FactSheet cerrado de la grilla (deltas vs la combinación más barata). PURO. */
export function buildGridFactSheet(destination: string, options: GridOption[]): GridFactSheet {
  const sorted = [...options].sort((a, b) => a.priceUsd - b.priceUsd);
  const cheapestUsd = sorted.length ? Math.round(sorted[0].priceUsd) : 0;
  const picks: GridFactPick[] = sorted.map((o) => ({
    ...o,
    priceUsd: Math.round(o.priceUsd),
    deltaVsCheapestUsd: Math.round(o.priceUsd) - cheapestUsd,
    confidence: o.confidence ?? null,
  }));
  return { currency: "USD", destination, count: picks.length, picks, cheapest: picks[0] ?? null };
}

function stopsLabel(stops: number): string {
  return stops === 0 ? "directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}
function confLabel(c: GridFactPick["confidence"]): string {
  return c === "confirmed" ? "confirmado" : c === "estimated" ? "estimado" : "";
}

/**
 * Explicación DETERMINISTA (fallback). Recomienda la combinación más barata y, si
 * otra combinación es MÁS BARATA estirando/acortando noches o corriendo la salida,
 * la ofrece como alternativa. Solo usa números del FactSheet.
 */
export function templateGridExplanation(fs: GridFactSheet): string {
  const cheap = fs.cheapest;
  if (!cheap) return "No hay combinaciones con precio para recomendar en esta grilla.";
  const head = `Para ${fs.destination}, lo más barato es salir el ${cheap.departureDate} y quedarte ${cheap.nights} noches: US$${cheap.priceUsd} (${stopsLabel(cheap.stops)}${
    cheap.durationMinutes ? `, ${durationLabel(cheap.durationMinutes)}` : ""
  }${confLabel(cheap.confidence) ? `, ${confLabel(cheap.confidence)}` : ""}).`;

  const alt = fs.picks[1];
  if (!alt) return head;
  const altPart =
    alt.deltaVsCheapestUsd > 0
      ? `La siguiente opción es el ${alt.departureDate} por ${alt.nights} noches, US$${alt.deltaVsCheapestUsd} más (US$${alt.priceUsd}).`
      : `Otra opción al mismo precio: ${alt.departureDate} por ${alt.nights} noches (US$${alt.priceUsd}).`;
  return `${head} ${altPart}`;
}

/** Enteros que la IA PUEDE mencionar: precios, deltas, escalas, duración, noches y partes de fecha. */
export function allowedGridNumbers(fs: GridFactSheet): Set<number> {
  const allow = new Set<number>();
  for (let i = 0; i <= Math.max(4, fs.count); i++) allow.add(i);
  for (const p of fs.picks) {
    allow.add(p.priceUsd);
    allow.add(p.deltaVsCheapestUsd);
    allow.add(p.stops);
    allow.add(p.nights);
    if (typeof p.durationMinutes === "number") {
      allow.add(p.durationMinutes);
      allow.add(Math.floor(p.durationMinutes / 60));
      allow.add(Math.round(p.durationMinutes / 60));
      allow.add(Math.ceil(p.durationMinutes / 60));
      allow.add(p.durationMinutes % 60);
    }
    // Partes de las fechas (año/mes/día) para que pueda nombrarlas sin trip​ear la guarda.
    for (const d of [p.departureDate, p.returnDate]) {
      if (!d) continue;
      for (const part of d.split("-")) allow.add(Number(part));
    }
  }
  return allow;
}

const SYSTEM_PROMPT = [
  "Sos un asistente de una agencia de viajes argentina.",
  "Recomendá al vendedor, en 2 a 4 frases en español rioplatense, qué combinación de SALIDA y NOCHES conviene para el destino, y el trade-off.",
  "REGLAS ESTRICTAS:",
  "- Usá ÚNICAMENTE los números del FactSheet (precios USD, deltas, escalas, duración, noches, fechas). No inventes ni calcules números nuevos.",
  "- Podés nombrar la fecha de salida y la cantidad de noches.",
  "- Distinguí 'confirmado' (vendible) de 'estimado' si aparece.",
  "- Si el vendedor hace una pregunta puntual, respondéla directamente con esos datos.",
  "- Conciso y accionable, sin markdown ni listas.",
].join("\n");

function buildUserPrompt(fs: GridFactSheet, question?: string): string {
  const ask = question?.trim()
    ? `Pregunta del vendedor: "${question.trim()}"\nRespondé esa pregunta recomendando qué combinación conviene, usando SOLO los números del FactSheet.`
    : "Recomendá qué combinación (salida × noches) conviene y el trade-off vs las otras.";
  return ["FactSheet (únicos datos que podés citar):", JSON.stringify(fs), "", ask].join("\n");
}

/**
 * Recomienda sobre la grilla de un destino. `question` (opcional) es el pedido libre
 * del vendedor. Sin `callLLM` (o si falla/valida mal) → fallback determinista.
 */
export async function explainGrid(
  destination: string,
  options: GridOption[],
  callLLM?: LLMCaller,
  question?: string,
): Promise<{ text: string; source: ExplanationSource; factSheet: GridFactSheet }> {
  const factSheet = buildGridFactSheet(destination, options);
  if (!factSheet.cheapest) {
    return { text: templateGridExplanation(factSheet), source: "empty", factSheet };
  }
  const fallback = templateGridExplanation(factSheet);
  if (!callLLM) return { text: fallback, source: "fallback", factSheet };
  try {
    const raw = (await callLLM(SYSTEM_PROMPT, buildUserPrompt(factSheet, question))).trim();
    if (raw && validateNumbers(raw, allowedGridNumbers(factSheet))) {
      return { text: raw, source: "ai", factSheet };
    }
  } catch {
    // LLM caído / timeout / número inventado → fallback
  }
  return { text: fallback, source: "fallback", factSheet };
}
