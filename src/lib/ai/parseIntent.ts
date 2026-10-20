/**
 * Interpretación del brief COMPLETO del cliente → intención de viaje (F3 ampliado).
 *
 * Evolución de `parseBrief`: además de los pesos/restricciones para el ranking,
 * extrae la intención estructurada (ruta, ventana de fechas, noches, pax). El
 * vendedor escribe "Córdoba a Madrid, 2 adultos, entre el 10 y 15 de octubre, 7 a
 * 10 noches, barato sin escalas largas, ~USD 5000" y el sistema arma un
 * `QuoteIntent` + `PreferenceProfile` para planificar y disparar la búsqueda masiva.
 *
 * Mismo patrón probado que `parseBrief`/`explain`:
 *   - LLM primario (JSON estructurado) → Zod (valida FORMATO) → fallback heurístico
 *     determinista si el LLM falla, no hay key, o devuelve algo inválido.
 *   - `callLLM` inyectable → testeable sin red.
 *
 * GUARDA ANTI-ALUCINACIÓN: a diferencia de `explain` (que usa un FactSheet CERRADO
 * porque el universo de números es acotado, ver [factsheet.ts]), acá la salida es
 * estructurada sobre un universo ABIERTO (cualquier aeropuerto/fecha). Por eso la
 * guarda es doble: (1) Zod valida SOLO el formato (IATA = 3 letras, fecha
 * YYYY-MM-DD, enteros sanos) y (2) el HUMANO CONFIRMA la interpretación (los chips
 * "Qué entendí" de la UI) antes de que se dispare cualquier búsqueda paga (Ignav).
 * La IA nunca reserva ni fija precios; solo propone parámetros de búsqueda.
 */

import { applyWeekdayPhrase, parseWeekdayPhrase } from "@/lib/quote/constraints";
import { z } from "zod";
import type { LLMCaller } from "./explain";
import {
  applyBudgetPer,
  constraintsSchema,
  extractJson,
  heuristicProfile,
  profileFromLlm,
  weightsSchema,
} from "./parseBrief";
import type { QuoteIntent } from "@/lib/quote/session";
import type { PreferenceProfile } from "@/lib/scoring/types";
import { extractRouteFromCities } from "./cityIata";
import { todayInAgencyTz } from "@/lib/dates";

export type IntentSource = "ai" | "heuristic";

export interface ParsedIntent {
  /** Ruta, ventana, noches, pax + `preferences` (pesos/restricciones). */
  intent: QuoteIntent;
  /** Perfil de ranking (pesos + restricciones). Igual que `parseBrief`. */
  profile: PreferenceProfile;
  source: IntentSource;
}

/** IATA de 3 letras (formato solamente). Rechaza "MADRID"; acepta "MAD". */
const iata3 = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, "IATA debe ser 3 letras")
  .transform((s) => s.toUpperCase());

/** Esquema del JSON que debe devolver el LLM. Todo opcional: "omití lo no dicho". */
const llmIntentSchema = z.object({
  route: z
    .object({
      origins: z.array(iata3).nullable().optional(),
      destinations: z.array(iata3).nullable().optional(),
    })
    .partial()
    .nullable()
    .optional(),
  dateWindow: z
    .object({
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      // El LLM devuelve 0 para pedidos ABIERTOS ("desde el 10", sin fin). Se acepta
      // (min 0) y `intentFromLlm` lo normaliza a un default sano — antes 0 hacía
      // fallar el parse y degradaba TODO a heurística (chips vacíos).
      windowDays: z.number().int().min(0).max(60).nullable().optional(),
    })
    .partial()
    .nullable()
    .optional(),
  nightsRange: z
    .object({
      // min 0 tolerante: downstream (buildNightsRangeExplicit) ya clampa a ≥1.
      min: z.number().int().min(0).max(60).nullable().optional(),
      max: z.number().int().min(0).max(60).nullable().optional(),
    })
    .partial()
    .nullable()
    .optional(),
  passengers: z
    .object({
      adults: z.number().int().min(1).max(9).nullable().optional(),
      children: z.number().int().min(0).max(9).nullable().optional(),
      infantsInSeat: z.number().int().min(0).max(9).nullable().optional(),
      infantsOnLap: z.number().int().min(0).max(9).nullable().optional(),
    })
    .partial()
    .nullable()
    .optional(),
  weights: weightsSchema.nullable().optional(),
  constraints: constraintsSchema.nullable().optional(),
});

const SYSTEM_PROMPT = [
  "Sos el asistente de una agencia de viajes argentina.",
  "Convertí el pedido en lenguaje natural de un vendedor en una intención de viaje estructurada.",
  "Respondé SOLO con JSON válido, sin markdown ni texto extra, con esta forma:",
  '{"route":{"origins":["COR"],"destinations":["MAD"]},"dateWindow":{"start":"2026-10-10","windowDays":6},"nightsRange":{"min":7,"max":10},"passengers":{"adults":2,"children":0,"infantsInSeat":0,"infantsOnLap":0},"weights":{"price":60,"duration":15,"stops":15,"schedule":10,"hotel":0},"constraints":{"maxLayoverHours":null,"budgetUsdMax":5000,"noSelfTransfer":false,"noOvernight":false}}',
  "REGLAS:",
  "- route: proponé el código IATA de aeropuerto de cada ciudad (ej. Madrid→MAD, Córdoba→COR). Si NO estás seguro del código, dejá el array VACÍO (el humano lo completa). Nunca inventes un IATA dudoso.",
  "- dateWindow.start: primera fecha posible de salida (YYYY-MM-DD). windowDays: cuántos días de salida abarca el pedido (ej. 'entre el 10 y 15 de octubre' → start 2026-10-10, windowDays 6). Una fecha exacta ('salgo el 12/03') → windowDays 1. Si el pedido es ABIERTO ('desde el 10', sin fin), usá windowDays 30 (nunca 0).",
  "- nightsRange: rango de noches de estadía ('7 a 10 noches' → min 7, max 10).",
  "- passengers: cantidad por tipo. Adultos 18+, niños 2-11, bebés <2.",
  "- weights: porcentajes 0-100 según prioridad (price alto = prioriza precio barato).",
  "- constraints: filtros duros. budgetUsdMax = presupuesto en USD. maxStops, maxLayoverHours (horas), noSelfTransfer, noOvernight.",
  "- Omití (o dejá null/vacío) TODO lo que el cliente no mencionó. No inventes datos.",
].join("\n");

/**
 * Códigos de 3 letras que NO son aeropuertos (falsos positivos comunes en un brief):
 * monedas y siglas. Evita que "~USD 5000" se lea como origen "USD".
 */
const NON_IATA = new Set([
  "USD", "EUR", "GBP", "ARS", "BRL", "CLP", "MXN", "COP", "UYU", "PEN", "BOB",
  "USS", "IVA", "PAX", "IDA", "MÁS", "MAS", "AÑO", "SÍN", "SIN", "CON", "POR",
]);

/** IATAs sueltos escritos EXPLÍCITAMENTE en el texto (mayúsculas, 3 letras). */
function explicitIatas(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(/\b([A-Z]{3})\b/g)) {
    if (!NON_IATA.has(m[1])) seen.add(m[1]);
  }
  return [...seen];
}

/**
 * Fallback heurístico DETERMINISTA (nunca falla). Extrae del texto lo que puede con
 * regex en español (pax, noches, presupuesto, pares de IATA explícitos) y reusa
 * `heuristicProfile` para pesos/restricciones. Las fechas relativas NO se inventan:
 * si no hay una fecha ISO explícita, `dateWindow` queda vacío para que el humano lo
 * complete (ver guarda en el header).
 */
export function heuristicIntent(brief: string): ParsedIntent {
  const t = brief.toLowerCase();
  const intent: QuoteIntent = {};

  // --- Pasajeros ---
  const adults = t.match(/(\d+)\s*adult/);
  const children = t.match(/(\d+)\s*(?:niñ|nin|chic|menor)/);
  const infants = t.match(/(\d+)\s*(?:beb[eé]|infant)/);
  if (adults || children || infants) {
    intent.passengers = {
      adults: adults ? Math.max(1, Number(adults[1])) : 1,
      children: children ? Number(children[1]) : 0,
      infantsInSeat: 0,
      infantsOnLap: infants ? Number(infants[1]) : 0,
    };
  }

  // --- Noches ("entre 7 y 10 noches" | "7 a 10 noches" | "10 noches") ---
  const nightsRange = t.match(/(?:entre\s*)?(\d{1,2})\s*(?:a|y|-|hasta)\s*(\d{1,2})\s*noch/);
  const nightsSingle = t.match(/(\d{1,2})\s*noch/);
  if (nightsRange) {
    const min = Number(nightsRange[1]);
    const max = Number(nightsRange[2]);
    intent.nightsRange = { min: Math.min(min, max), max: Math.max(min, max) };
  } else if (nightsSingle) {
    const n = Number(nightsSingle[1]);
    intent.nightsRange = { min: n, max: n };
  }

  // --- Fecha ISO explícita (única fecha que NO se inventa) ---
  const isoStart = brief.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoStart) {
    // Con noches es el inicio de una grilla (30 días para explorar); sin noches es un
    // solo ida en ESA fecha (si no, el plan recorrería 30 días de búsquedas pagas).
    intent.dateWindow = { start: isoStart[1], windowDays: intent.nightsRange ? 30 : 1 };
  }

  // --- Ruta: IATAs explícitos (ej. "COR a MAD") + nombres de ciudad conocidos
  //     (ej. "Córdoba a Madrid") vía diccionario determinista. Los IATAs escritos
  //     tienen prioridad; las ciudades rellenan lo que falte. ---
  const codes = explicitIatas(brief);
  let origins: string[] = [];
  let destinations: string[] = [];
  if (codes.length >= 2) {
    origins = [codes[0]];
    destinations = codes.slice(1);
  } else if (codes.length === 1) {
    origins = [codes[0]];
  }
  const fromCities = extractRouteFromCities(brief);
  if (origins.length === 0 && fromCities.origins.length) origins = fromCities.origins;
  if (destinations.length === 0 && fromCities.destinations.length) destinations = fromCities.destinations;
  if (origins.length || destinations.length) intent.route = { origins, destinations };

  // --- Pesos + restricciones (incluye presupuesto USD) reusando parseBrief ---
  const profile = heuristicProfile(brief);
  intent.preferences = profile;

  return { intent, profile, source: "heuristic" };
}

/**
 * El LLM no sabe qué día es: "noviembre" puede volver con un año ya pasado, y la
 * grilla en el pasado da 0 resultados sin avisar. Determinista: una fecha pasada
 * se lleva a la próxima ocurrencia de ese mes/día; si cae en el mes en curso
 * (ventana ya empezada), arranca hoy.
 */
export function futureStart(start: string, today: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start >= today) return start;
  const y = Number(today.slice(0, 4));
  const thisYear = `${y}${start.slice(4)}`;
  if (thisYear.slice(0, 7) === today.slice(0, 7)) return today;
  return thisYear >= today ? thisYear : `${y + 1}${start.slice(4)}`;
}

/**
 * El LLM a veces devuelve la ruta incompleta ("Rio o Salvador" → destinos vacíos,
 * aunque sabe los códigos) y el research arranca sin destinos. Lo que falte se
 * completa con el diccionario determinista de ciudades; lo que el LLM dio, gana.
 */
function completeRoute(
  origins: string[],
  destinations: string[],
  brief: string,
): { origins: string[]; destinations: string[] } {
  if (origins.length && destinations.length) return { origins, destinations };
  const cities = extractRouteFromCities(brief);
  if (!origins.length && !destinations.length) return cities;
  const found = [...cities.origins, ...cities.destinations];
  if (!destinations.length) {
    return { origins, destinations: found.filter((c) => !origins.includes(c)) };
  }
  return { origins: cities.origins.filter((c) => !destinations.includes(c)), destinations };
}

/** Arma el `QuoteIntent` desde el JSON validado del LLM + el perfil derivado. */
function intentFromLlm(
  parsed: z.infer<typeof llmIntentSchema>,
  profile: PreferenceProfile,
  brief: string,
  today: string = todayInAgencyTz(),
): QuoteIntent {
  const intent: QuoteIntent = { preferences: profile };

  const route = completeRoute(parsed.route?.origins ?? [], parsed.route?.destinations ?? [], brief);
  if (route.origins.length || route.destinations.length) intent.route = route;
  if (parsed.dateWindow?.start) {
    // 0/ausente (pedido abierto) → default 30 días de ventana.
    const wd = parsed.dateWindow.windowDays;
    intent.dateWindow = {
      start: futureStart(parsed.dateWindow.start, today),
      windowDays: wd && wd >= 1 ? wd : 30,
    };
  }
  if (parsed.nightsRange?.min != null || parsed.nightsRange?.max != null) {
    const min = parsed.nightsRange.min ?? parsed.nightsRange.max ?? 1;
    const max = parsed.nightsRange.max ?? parsed.nightsRange.min ?? min;
    // Clampa a ≥1 por si el LLM mandó 0.
    intent.nightsRange = { min: Math.max(1, Math.min(min, max)), max: Math.max(1, Math.max(min, max)) };
  }
  if (parsed.passengers && Object.keys(parsed.passengers).length > 0) {
    intent.passengers = {
      adults: parsed.passengers.adults ?? 1,
      children: parsed.passengers.children ?? 0,
      infantsInSeat: parsed.passengers.infantsInSeat ?? 0,
      infantsOnLap: parsed.passengers.infantsOnLap ?? 0,
    };
  }
  return intent;
}

/**
 * Interpreta el brief completo. LLM primario (JSON validado por FORMATO) → si
 * falla/inválido, heurística determinista. Nunca queda sin resultado.
 */
/** Intentos del LLM antes de rendirse a la heurística (resiliencia ante fallos transitorios). */
const LLM_ATTEMPTS = 2;

export interface ParseIntentOptions {
  /** "Hoy" (YYYY-MM-DD) en la zona de la agencia. Inyectable para tests; default: el reloj real. */
  today?: string;
}

export async function parseIntent(brief: string, callLLM?: LLMCaller, opts: ParseIntentOptions = {}): Promise<ParsedIntent> {
  if (callLLM) {
    // Reintenta ante fallos TRANSITORIOS (timeout/5xx/JSON truncado ocasional): el
    // LLM es confiable ~7s, pero una llamada lenta o rota no debe degradar a
    // heurística sin darle una segunda chance. Recién si TODOS fallan, heurística.
    for (let attempt = 0; attempt < LLM_ATTEMPTS; attempt++) {
      try {
        const today = opts.today ?? todayInAgencyTz();
        const raw = await callLLM(
          `${SYSTEM_PROMPT}

HOY es ${today}. Un mes sin año es la PRÓXIMA ocurrencia de ese mes desde hoy; nunca una fecha pasada.`,
          brief,
        );
        const parsed = llmIntentSchema.parse(extractJson(raw));
        const profile = profileFromLlm({
          weights: parsed.weights,
          constraints: parsed.constraints,
        });
        // Sin señales de pesos/constraints del LLM → completá con la heurística del
        // brief (el default de pesos es genérico; la heurística lee "barato", etc.).
        const base = parsed.weights || parsed.constraints ? profile : heuristicProfile(brief);
        // Los días de la semana los lee el parser determinista, no el LLM (no están en
        // su esquema): así "no puede salir un domingo" nunca depende del modelo.
        const finalProfile = {
          ...base,
          constraints: applyBudgetPer(applyWeekdayPhrase(base.constraints ?? {}, parseWeekdayPhrase(brief)), brief),
        };
        const intent = intentFromLlm(parsed, finalProfile, brief, today);
        return { intent, profile: finalProfile, source: "ai" };
      } catch {
        // LLM caído / JSON inválido / formato inválido → reintenta; si es el último, heurística.
      }
    }
  }
  return heuristicIntent(brief);
}
