/**
 * FactSheet + guarda anti-alucinación (Fase F2).
 *
 * La IA solo EXPLICA lo que el sistema ya computó; NUNCA inventa un número. Para
 * garantizarlo:
 *   1) `buildFactSheet` arma un objeto CERRADO con los únicos datos que la IA puede
 *      citar (precios USD, deltas, escalas, duración, confidence de cada vista);
 *   2) `templateExplanation` produce una explicación DETERMINISTA (fallback que
 *      siempre es correcto, aunque más seca);
 *   3) `allowedNumbers` + `validateNumbers` verifican que TODO número del texto de
 *      la IA exista en el FactSheet — si aparece uno que no está, se rechaza y se
 *      cae al fallback. Así nunca se muestra un número inventado.
 *
 * Todo PURO y testeable.
 */

import type { RankingResult, ScoredCandidate } from "@/lib/scoring/types";

/** Datos citables de una opción (una de las 4 vistas). */
export interface FactPick {
  id: string;
  priceUsd: number;
  deltaVsCheapestUsd: number;
  stops: number;
  durationMinutes: number | null;
  premium: boolean;
  confidence: "estimated" | "confirmed" | null;
}

/** Conjunto CERRADO de hechos que la IA puede citar. */
export interface FactSheet {
  currency: "USD";
  consideredCount: number;
  cheapest: FactPick | null;
  bestOverall: FactPick | null;
  bestValue: FactPick | null;
  bestSchedule: FactPick | null;
}

function pickOf(sc: ScoredCandidate | null): FactPick | null {
  if (!sc) return null;
  return {
    id: sc.candidate.id,
    priceUsd: Math.round(sc.candidate.priceUsd),
    deltaVsCheapestUsd: Math.round(sc.deltaVsCheapestUsd),
    stops: sc.candidate.stops,
    durationMinutes: sc.candidate.durationMinutes,
    premium: sc.premium,
    confidence: sc.candidate.confidence ?? null,
  };
}

/** Arma el FactSheet a partir del resultado del motor de scoring. PURO. */
export function buildFactSheet(r: RankingResult): FactSheet {
  return {
    currency: "USD",
    consideredCount: r.consideredCount,
    cheapest: pickOf(r.cheapest),
    bestOverall: pickOf(r.bestOverall),
    bestValue: pickOf(r.bestValue),
    bestSchedule: pickOf(r.bestSchedule),
  };
}

/** "12h 50m" desde minutos (o "" si null). */
export function durationLabel(min: number | null): string {
  if (typeof min !== "number") return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function stopsLabel(stops: number): string {
  return stops === 0 ? "directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}

function confLabel(c: FactPick["confidence"]): string {
  return c === "confirmed" ? "confirmado" : c === "estimated" ? "estimado" : "";
}

/**
 * Explicación DETERMINISTA (fallback). Compara la más barata con la mejor en
 * general y expone el trade-off en USD. Nunca inventa: usa solo el FactSheet.
 */
export function templateExplanation(fs: FactSheet): string {
  const cheap = fs.cheapest;
  const best = fs.bestOverall;
  if (!cheap) return "No hay opciones vendibles para comparar.";

  const cheapPart = `La más barata cuesta USD ${cheap.priceUsd} (${stopsLabel(cheap.stops)}${
    cheap.durationMinutes ? `, ${durationLabel(cheap.durationMinutes)}` : ""
  }${confLabel(cheap.confidence) ? `, ${confLabel(cheap.confidence)}` : ""}).`;

  if (!best || best.id === cheap.id) {
    return `${cheapPart} Es también la mejor opción según las prioridades actuales.`;
  }

  const bestPart =
    best.deltaVsCheapestUsd > 0
      ? `Por USD ${best.deltaVsCheapestUsd} más (USD ${best.priceUsd}), la mejor en general es ${stopsLabel(
          best.stops,
        )}${best.durationMinutes ? ` y ${durationLabel(best.durationMinutes)}` : ""}${
          best.premium ? " (premium)" : ""
        }.`
      : `La mejor en general (USD ${best.priceUsd}) es ${stopsLabel(best.stops)}.`;

  return `${cheapPart} ${bestPart}`;
}

/**
 * Conjunto de enteros que la IA PUEDE mencionar: precios, deltas, escalas, y las
 * componentes de duración (total, horas, minutos) de cada vista, más los conteos
 * chicos. Cualquier otro número en el texto se considera inventado.
 */
export function allowedNumbers(fs: FactSheet): Set<number> {
  const allow = new Set<number>();
  // Conteos chicos (cantidad de opciones, ordinales, 0..N).
  for (let i = 0; i <= Math.max(4, fs.consideredCount); i++) allow.add(i);

  const add = (p: FactPick | null) => {
    if (!p) return;
    allow.add(p.priceUsd);
    allow.add(p.deltaVsCheapestUsd);
    allow.add(p.stops);
    if (typeof p.durationMinutes === "number") {
      allow.add(p.durationMinutes);
      allow.add(Math.floor(p.durationMinutes / 60));
      allow.add(p.durationMinutes % 60);
    }
  };
  add(fs.cheapest);
  add(fs.bestOverall);
  add(fs.bestValue);
  add(fs.bestSchedule);
  return allow;
}

/**
 * ¿Todos los números del texto están permitidos? Extrae runs de dígitos (quitando
 * separadores de miles) y verifica cada uno contra `allowed`. Si aparece uno no
 * permitido → false (el llamador cae al fallback). Conservador a propósito: preferir
 * fallback correcto antes que arriesgar un número inventado.
 */
export function validateNumbers(text: string, allowed: Set<number>): boolean {
  const cleaned = text.replace(/[.,](?=\d{3}\b)/g, ""); // quita separadores de miles
  const nums = cleaned.match(/\d+/g);
  if (!nums) return true;
  for (const n of nums) {
    if (!allowed.has(Number(n))) return false;
  }
  return true;
}
