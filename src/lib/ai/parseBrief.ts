/**
 * Interpretación del brief del cliente → PreferenceProfile (Fase F3).
 *
 * "Quiero algo barato pero no quiero escalas de 15 horas y prefiero buenos
 * horarios" → { weights, constraints } que alimentan el motor de scoring
 * (determinista). La IA solo INTERPRETA la intención; no calcula precios ni
 * decide el ranking.
 *
 * Seguridad, igual que F2:
 *   - LLM primario: se le pide SOLO JSON estructurado; se valida con Zod y se
 *     acota (weights 0..100, constraints con rangos sanos).
 *   - Fallback DETERMINISTA por heurística de palabras clave si el LLM falla, no
 *     hay key, o devuelve algo inválido. Nunca queda sin resultado.
 *
 * `callLLM` entra por parámetro → testeable sin red.
 */

import { z } from "zod";
import type { LLMCaller } from "./explain";
import { DEFAULT_WEIGHTS, resolveWeights } from "@/lib/scoring/weights";
import type { Constraints, PreferenceProfile, Weights } from "@/lib/scoring/types";
import { applyWeekdayPhrase, parseWeekdayPhrase } from "@/lib/quote/constraints";

export type ProfileSource = "ai" | "heuristic";

export interface ParsedBrief {
  profile: PreferenceProfile;
  source: ProfileSource;
}

/**
 * Sub-schemas de pesos y restricciones, reusados por `parseIntent` (F3 ampliado)
 * para no duplicar la forma. Todo opcional/parcial: "omití lo no mencionado".
 */
export const weightsSchema = z
  .object({
    price: z.number().nullable(),
    duration: z.number().nullable(),
    stops: z.number().nullable(),
    schedule: z.number().nullable(),
    hotel: z.number().nullable(),
  })
  .partial();

export const constraintsSchema = z
  .object({
    maxStops: z.number().nullable(),
    maxLayoverHours: z.number().nullable(),
    budgetUsdMax: z.number().nullable(),
    noSelfTransfer: z.boolean().nullable(),
    noOvernight: z.boolean().nullable(),
  })
  .partial();

/** Esquema del JSON que debe devolver el LLM (todo opcional/parcial). */
const llmSchema = z.object({
  weights: weightsSchema.nullable().optional(),
  constraints: constraintsSchema.nullable().optional(),
});

const SYSTEM_PROMPT = [
  "Convertí el pedido de un cliente en preferencias estructuradas para rankear vuelos.",
  "Respondé SOLO con JSON válido, sin markdown ni texto extra, con esta forma:",
  '{"weights":{"price":50,"duration":15,"stops":15,"schedule":10,"hotel":10},"constraints":{"maxStops":null,"maxLayoverHours":null,"budgetUsdMax":null,"noSelfTransfer":false,"noOvernight":false}}',
  "REGLAS:",
  "- weights: porcentajes 0-100 según prioridad (price alto = prioriza precio barato).",
  "- Omití (o dejá null/false) lo que el cliente NO mencionó. No inventes valores.",
  "- constraints son filtros duros: maxStops (escalas máx), maxLayoverHours (horas de escala máx), budgetUsdMax (presupuesto USD), noSelfTransfer, noOvernight.",
].join("\n");

/** Acota un peso a 0..100. */
export function clampWeight(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** Normaliza pesos+constraints (crudos del LLM) a un PreferenceProfile válido. */
export function profileFromLlm(parsed: {
  weights?: Partial<Record<keyof Weights, number | null | undefined>> | null;
  constraints?: Record<string, unknown> | null;
}): PreferenceProfile {
  const wOverride: Partial<Weights> = {};
  if (parsed.weights) {
    for (const k of Object.keys(parsed.weights) as (keyof Weights)[]) {
      const v = parsed.weights[k];
      if (typeof v === "number" && Number.isFinite(v)) wOverride[k] = clampWeight(v);
    }
  }
  const constraints = sanitizeConstraints(parsed.constraints);
  return { weights: resolveWeights(wOverride), constraints };
}

/** "por persona", "por cabeza", "c/u", "cada uno": el presupuesto es por pasajero. */
export const PER_PERSON = /\bpor\s+(persona|cabeza|pasajero|pax|adulto)\b|\bc\/u\b|\bcada\s+uno\b|\bper\s*c[aá]pita\b/i;

/**
 * Marca el presupuesto como por persona si el texto lo dice. Determinista (no depende
 * del LLM, igual que los días de la semana).
 */
export function applyBudgetPer(c: Constraints, text: string): Constraints {
  if (typeof c.budgetUsdMax !== "number" || !PER_PERSON.test(text)) return c;
  return { ...c, budgetPer: "person" };
}

/** Acota constraints a rangos sanos; descarta lo inválido. */
export function sanitizeConstraints(c?: Record<string, unknown> | null): Constraints {
  const out: Constraints = {};
  if (!c) return out;
  if (typeof c.maxStops === "number" && c.maxStops >= 0) out.maxStops = Math.floor(c.maxStops);
  if (typeof c.maxLayoverHours === "number" && c.maxLayoverHours > 0)
    out.maxLayoverHours = c.maxLayoverHours;
  if (typeof c.budgetUsdMax === "number" && c.budgetUsdMax > 0) out.budgetUsdMax = c.budgetUsdMax;
  if (c.noSelfTransfer === true) out.noSelfTransfer = true;
  if (c.noOvernight === true) out.noOvernight = true;
  const days = (v: unknown) =>
    Array.isArray(v) ? [...new Set(v.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))] : [];
  const dep = days(c.excludeDepartureWeekdays);
  const ret = days(c.excludeReturnWeekdays);
  if (dep.length) out.excludeDepartureWeekdays = dep;
  if (ret.length) out.excludeReturnWeekdays = ret;
  return out;
}

/** Extrae el primer objeto JSON de un texto (por si el LLM agrega ruido). */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("sin JSON");
  return JSON.parse(text.slice(start, end + 1));
}

/**
 * Heurística DETERMINISTA por palabras clave (fallback). Parte de los pesos default
 * y los ajusta + agrega restricciones según lo que diga el brief. Nunca falla.
 */
export function heuristicProfile(brief: string): PreferenceProfile {
  const t = brief.toLowerCase();
  const w: Weights = { ...DEFAULT_WEIGHTS };
  const c: Constraints = {};

  const bump = (k: keyof Weights, d: number) => {
    w[k] = clampWeight(w[k] + d);
  };

  if (/barat|económic|economic|econom[ií]a|gastar (lo )?menos|lo m[aá]s barato|precio/.test(t)) {
    bump("price", 15);
  }
  if (/directo|sin escala|sin conexion|sin conexión/.test(t)) {
    c.maxStops = 0;
    bump("stops", 15);
  }
  // "no quiero escalas largas" / "no pasar 15 horas en una escala"
  const layMatch = t.match(/(\d{1,2})\s*h(?:ora)?s?[^.]*escala|escala[^.]*(\d{1,2})\s*h(?:ora)?s?/);
  if (layMatch) {
    c.maxLayoverHours = Number(layMatch[1] ?? layMatch[2]);
    bump("stops", 10);
  } else if (/escala.*larg|larg.*escala|escalas? (muy )?larg/.test(t)) {
    c.maxLayoverHours = 6;
    bump("stops", 10);
  }
  if (/noctur|red.?eye|de noche|vuelo de noche/.test(t)) {
    c.noOvernight = true;
    bump("schedule", 10);
  }
  if (/horario|hora de salida|salir temprano|buen(os)? horario/.test(t)) {
    bump("schedule", 10);
  }
  if (/autoconex|self.?transfer|conexi[oó]n por mi cuenta/.test(t)) {
    c.noSelfTransfer = true;
  }
  if (/r[aá]pid|m[aá]s corto|menos horas|menor duraci[oó]n|duraci[oó]n/.test(t)) {
    bump("duration", 10);
  }
  // Presupuesto: "USD 800", "800 usd", "hasta 800 dólares"
  const budget = t.match(/(?:usd|us\$|\$)\s*(\d{2,6})|(\d{2,6})\s*(?:usd|us\$|d[oó]lares|dolares)/);
  if (budget) {
    const n = Number(budget[1] ?? budget[2]);
    if (n > 0) c.budgetUsdMax = n;
  }

  // Días de la semana ("no puede salir un domingo"): determinista, lo lee siempre.
  return { weights: w, constraints: applyBudgetPer(applyWeekdayPhrase(c, parseWeekdayPhrase(brief)), brief) };
}

/**
 * Interpreta el brief. LLM primario (JSON validado) → si falla/inválido, heurística.
 */
export async function parseBrief(brief: string, callLLM?: LLMCaller): Promise<ParsedBrief> {
  if (callLLM) {
    try {
      const raw = await callLLM(SYSTEM_PROMPT, brief);
      const parsed = llmSchema.parse(extractJson(raw));
      return { profile: profileFromLlm(parsed), source: "ai" };
    } catch {
      // LLM caído / JSON inválido → heurística
    }
  }
  return { profile: heuristicProfile(brief), source: "heuristic" };
}
