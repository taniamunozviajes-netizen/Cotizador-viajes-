/**
 * suggestDestinations — la IA propone DESTINOS candidatos ante un pedido ABIERTO (Fase 2).
 *
 * Caso: "Europa, playa, algo barato para septiembre". El vendedor no sabe (ni tiene
 * por qué saber) los IATA. La IA propone una lista de aeropuertos candidatos; el
 * HUMANO confirma/edita en chips y recién ahí se dispara el research (que sí precia
 * y rankea deterministamente). La IA SOLO propone destinos: no precia, no rankea, no
 * reserva.
 *
 * Mismo patrón que `parseIntent`: LLM primario (JSON validado por FORMATO: IATA de 3
 * letras) → fallback DETERMINISTA (diccionario región/tema→IATA, pobre pero útil).
 * `callLLM` inyectable → testeable sin red.
 */

import type { LLMCaller } from "./explain";
import { extractJson } from "./parseBrief";
import { z } from "zod";

export type SuggestSource = "ai" | "fallback";

export interface SuggestResult {
  /** IATAs candidatos (deduplicados, en orden, capeados). */
  iatas: string[];
  source: SuggestSource;
  /** Nota honesta de dónde salieron (útil cuando cae al fallback). */
  note?: string;
}

const iata3 = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/)
  .transform((s) => s.toUpperCase());

const llmSchema = z.object({ destinations: z.array(iata3) });

const DEFAULT_MAX = 6;

/**
 * Diccionario DETERMINISTA región/tema → IATAs candidatos (fallback pobre). Se unen
 * los grupos que matchean palabras del brief; sin match, un set popular genérico.
 */
const KEYWORD_IATAS: Array<{ keys: string[]; iatas: string[] }> = [
  { keys: ["europa", "europe"], iatas: ["MAD", "BCN", "FCO", "CDG", "LIS"] },
  { keys: ["españa", "espana", "spain"], iatas: ["MAD", "BCN", "AGP", "PMI"] },
  { keys: ["italia", "italy"], iatas: ["FCO", "MXP", "VCE", "NAP"] },
  { keys: ["francia", "france", "paris"], iatas: ["CDG", "NCE"] },
  { keys: ["playa", "beach", "caribe", "caribbean"], iatas: ["PUJ", "CUN", "MIA"] },
  { keys: ["brasil", "brazil"], iatas: ["GRU", "GIG"] },
  { keys: ["sudamerica", "sudamérica", "latinoamerica"], iatas: ["SCL", "LIM", "BOG", "MVD"] },
  { keys: ["eeuu", "estados unidos", "usa", "united states"], iatas: ["JFK", "MIA", "LAX", "MCO"] },
  { keys: ["portugal", "lisboa", "lisbon"], iatas: ["LIS", "OPO"] },
];

const POPULAR_FALLBACK = ["MAD", "BCN", "FCO", "MIA", "GRU"];

/** Fallback determinista: une los grupos que matchean el brief (o un set popular). */
export function fallbackDestinations(brief: string, max = DEFAULT_MAX): string[] {
  const t = brief.toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  for (const group of KEYWORD_IATAS) {
    if (group.keys.some((k) => t.includes(k))) {
      for (const iata of group.iatas) {
        if (!seen.has(iata)) {
          seen.add(iata);
          out.push(iata);
        }
      }
    }
  }
  const base = out.length ? out : POPULAR_FALLBACK;
  return base.slice(0, max);
}

const SYSTEM_PROMPT = [
  "Sos el asistente de una agencia de viajes argentina.",
  "El vendedor describe un pedido ABIERTO de destino (una región, un clima, un tipo de viaje, un presupuesto), SIN nombrar ciudades concretas.",
  "Proponé entre 3 y 6 aeropuertos candidatos que encajen con el pedido.",
  "Respondé SOLO JSON válido, sin markdown: {\"destinations\":[\"MAD\",\"BCN\",\"FCO\"]}",
  "REGLAS:",
  "- Usá códigos IATA de aeropuerto de 3 letras, en mayúscula. Si dudás del código, no lo incluyas (mejor pocos y correctos).",
  "- Proponé destinos VARIADOS y realistas para el pedido; no repitas.",
  "- NO precies, NO ordenes por precio, NO reserves. Solo proponés candidatos; el humano confirma.",
].join("\n");

/**
 * Propone destinos candidatos para un pedido abierto. LLM primario (JSON validado) →
 * fallback determinista si no hay `callLLM`, falla, o no devuelve IATAs válidos.
 * Nunca queda sin resultado.
 */
export async function suggestDestinations(
  brief: string,
  callLLM?: LLMCaller,
  max = DEFAULT_MAX,
): Promise<SuggestResult> {
  if (callLLM) {
    try {
      const raw = await callLLM(SYSTEM_PROMPT, brief);
      const parsed = llmSchema.parse(extractJson(raw));
      const iatas = [...new Set(parsed.destinations)].slice(0, max);
      if (iatas.length > 0) return { iatas, source: "ai" };
    } catch {
      // LLM caído / JSON inválido / sin IATAs → fallback
    }
  }
  return {
    iatas: fallbackDestinations(brief, max),
    source: "fallback",
    note: "Sugerencia básica (sin IA): revisá y ajustá los destinos antes de comparar.",
  };
}
