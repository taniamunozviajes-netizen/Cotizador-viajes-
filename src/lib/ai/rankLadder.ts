/**
 * rankLadder — cerebro HÍBRIDO del research (Fase 3).
 *
 * Un LLM reordena y PODA el ladder de estrategias del `researchDirector`: dado el
 * conjunto de movidas posibles (cada una = una palanca en un destino), elige el ORDEN
 * y cuáles vale la pena correr para encontrar la mejor tarifa con menos movidas.
 *
 * Límite duro (no negociable): la IA SOLO devuelve una selección/orden de índices que
 * YA existen. No inventa movidas, no fija precios, no scorea. Si su salida es inválida
 * o el LLM falla, se cae al orden determinista original. El precio/ranking siguen 100%
 * en el motor determinista.
 *
 * PURO respecto de la red: el LLM entra por parámetro (`callLLM`). Testeable.
 */

import { extractJson } from "./parseBrief";
import type { LLMCaller } from "./explain";

/** Info compacta de una movida para que la IA decida (sin precios). */
export interface LadderMoveInfo {
  index: number;
  lever: string;
  destination: string;
  note: string;
}

export interface RankLadderResult {
  /** Índices (de `moves`) en el orden elegido; subconjunto = poda. */
  order: number[];
  /** Por qué la IA eligió ese orden (para mostrar en la UI). */
  rationale: string;
  source: "ai" | "fallback";
}

/** Objetivo del research, para que la IA priorice con contexto (sin números de precio). */
export interface RankGoal {
  origins: string[];
  destinations: string[];
  /** Presupuesto máximo en USD si el cliente lo fijó (contexto, no lo usa para preciar). */
  budgetUsdMax?: number | null;
}

const SYSTEM_PROMPT = [
  "Sos el DIRECTOR de research de una agencia de viajes. Coordinás un bot que prueba estrategias de búsqueda de vuelos (palancas) por destino.",
  "Te doy la lista de MOVIDAS posibles (cada una: índice, palanca, destino, descripción) y el objetivo del cliente.",
  "Tu tarea: elegir el ORDEN de las movidas y PODAR las que no aportan, para encontrar la mejor tarifa con la MENOR cantidad de movidas.",
  "Palancas típicas por valor: baseline (imprescindible, primero), widen-dates y alt-airports suelen ayudar, relax-filters solo si el cliente puso filtros, pos-sweep es incierto.",
  "REGLAS ESTRICTAS:",
  "- Devolvé SOLO JSON válido: {\"order\":[índices],\"rationale\":\"1 frase\"}.",
  "- Usá ÚNICAMENTE índices que existan en la lista. No inventes movidas ni números.",
  "- Poné baseline de cada destino primero. No repitas índices.",
  "- No menciones ni inventes precios: vos ordenás estrategias, el sistema calcula los precios.",
].join("\n");

function buildUserPrompt(moves: LadderMoveInfo[], goal: RankGoal): string {
  return [
    `Objetivo: origen ${goal.origins.join("/")} → destinos ${goal.destinations.join(", ")}${
      goal.budgetUsdMax ? ` (presupuesto ≤ US$${goal.budgetUsdMax})` : ""
    }.`,
    "Movidas posibles:",
    JSON.stringify(moves),
    "",
    'Respondé el orden y la poda como {"order":[...],"rationale":"..."}.',
  ].join("\n");
}

/** Valida y normaliza el `order` del LLM: solo índices válidos, únicos, en orden. */
function sanitizeOrder(raw: unknown, validCount: number): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const v of raw) {
    const n = typeof v === "number" ? v : Number(v);
    if (Number.isInteger(n) && n >= 0 && n < validCount && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/**
 * Pide a la IA el orden/poda del ladder. Sin `callLLM` (o si falla/valida mal), cae al
 * orden ORIGINAL completo (identidad). Nunca devuelve índices inexistentes.
 */
export async function rankLadder(
  moves: LadderMoveInfo[],
  goal: RankGoal,
  callLLM?: LLMCaller,
): Promise<RankLadderResult> {
  const identity = moves.map((_, i) => i);
  if (!callLLM || moves.length === 0) {
    return { order: identity, rationale: "Orden determinista por valor esperado.", source: "fallback" };
  }
  try {
    const raw = await callLLM(SYSTEM_PROMPT, buildUserPrompt(moves, goal));
    const parsed = extractJson(raw) as { order?: unknown; rationale?: unknown };
    const order = sanitizeOrder(parsed?.order, moves.length);
    if (order.length === 0) {
      return { order: identity, rationale: "Orden determinista (IA no devolvió un orden válido).", source: "fallback" };
    }
    const rationale =
      typeof parsed?.rationale === "string" && parsed.rationale.trim()
        ? parsed.rationale.trim().slice(0, 300)
        : "La IA reordenó las estrategias.";
    return { order, rationale, source: "ai" };
  } catch {
    return { order: identity, rationale: "Orden determinista (la IA no respondió).", source: "fallback" };
  }
}
