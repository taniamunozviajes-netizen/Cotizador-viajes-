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
import { allowedContextNumbers, type PriceContext } from "@/lib/flights/priceIntelligence";

/** Datos citables de una opción (una de las 4 vistas). */
export interface FactPick {
  id: string;
  priceUsd: number;
  deltaVsCheapestUsd: number;
  stops: number;
  durationMinutes: number | null;
  premium: boolean;
  confidence: "estimated" | "confirmed" | null;
  /** Escala más larga en minutos (0 = directo); null si no se conoce. */
  longestLayoverMinutes: number | null;
}

/** Conjunto CERRADO de hechos que la IA puede citar. */
export interface FactSheet {
  currency: "USD";
  consideredCount: number;
  cheapest: FactPick | null;
  cheapestWithBaggage: FactPick | null;
  bestOverall: FactPick | null;
  bestValue: FactPick | null;
  bestSchedule: FactPick | null;
  /** Escala más corta (la menor "escala más larga"; desempate por precio). */
  shortestLayover: FactPick | null;
  /**
   * F7: contexto histórico del precio, si se consultó. Entra al factsheet para que
   * la IA pueda decir "está bajo respecto del histórico" — pero SOLO con estos
   * números. Sin contexto (o con muestra chica) no hay nada que citar y la IA no
   * debe hablar de histórico: `templateExplanation` tampoco lo menciona.
   */
  priceContext?: PriceContext | null;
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
    longestLayoverMinutes:
      typeof sc.candidate.longestLayoverHours === "number" ? Math.round(sc.candidate.longestLayoverHours * 60) : null,
  };
}

/** Arma el FactSheet a partir del resultado del motor de scoring. PURO. */
export function buildFactSheet(r: RankingResult, priceContext?: PriceContext | null): FactSheet {
  return {
    currency: "USD",
    consideredCount: r.consideredCount,
    cheapest: pickOf(r.cheapest),
    cheapestWithBaggage: pickOf(r.cheapestWithBaggage),
    bestOverall: pickOf(r.bestOverall),
    bestValue: pickOf(r.bestValue),
    bestSchedule: pickOf(r.bestSchedule),
    shortestLayover: pickOf(r.shortestLayover ?? null),
    // Solo entra si hay muestra real: un contexto "none" no aporta nada citable.
    priceContext: priceContext && priceContext.source !== "none" ? priceContext : null,
  };
}

/** "12h 50m" desde minutos (o "" si null). */
export function durationLabel(min: number | null): string {
  if (typeof min !== "number") return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m`;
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
/**
 * Frase determinista del contexto histórico (F7). Vacía si no hay muestra: sin
 * datos no se dice nada, ni siquiera "no tenemos datos" — el fallback explica
 * precios, y el vacío lo comunica la UI donde corresponde.
 *
 * Siempre menciona el `sampleSize`: un percentil sobre 9 observaciones y uno sobre
 * 900 se leen igual si no se dice cuántas son.
 */
export function contextPart(c: PriceContext | null | undefined): string {
  if (!c || c.source === "none" || c.percentile === null) return "";
  const pct = Math.round(c.percentile * 100);
  const posicion =
    pct <= 25 ? "barato" : pct >= 75 ? "caro" : "en la mitad de la tabla";
  const tendencia =
    c.trend === "up"
      ? " La ruta viene subiendo."
      : c.trend === "down"
        ? " La ruta viene bajando."
        : "";
  return ` Contra el histórico propio está ${posicion}: percentil ${pct} sobre ${c.sampleSize} observaciones de los últimos ${c.lookbackDays} días (mediana USD ${Math.round(c.medianUsd ?? 0)}).${tendencia}`;
}

export function templateExplanation(fs: FactSheet): string {
  const cheap = fs.cheapest;
  const best = fs.bestOverall;
  if (!cheap) return "No hay opciones vendibles para comparar.";

  const cheapPart = `La más barata cuesta USD ${cheap.priceUsd} (${stopsLabel(cheap.stops)}${
    cheap.durationMinutes ? `, ${durationLabel(cheap.durationMinutes)}` : ""
  }${confLabel(cheap.confidence) ? `, ${confLabel(cheap.confidence)}` : ""}).`;

  const layover = layoverPart(fs);
  if (!best || best.id === cheap.id) {
    return `${cheapPart} Es también la mejor opción según las prioridades actuales.${layover}${contextPart(fs.priceContext)}`;
  }

  const bestPart =
    best.deltaVsCheapestUsd > 0
      ? `Por USD ${best.deltaVsCheapestUsd} más (USD ${best.priceUsd}), la mejor en general es ${stopsLabel(
          best.stops,
        )}${best.durationMinutes ? ` y ${durationLabel(best.durationMinutes)}` : ""}${
          best.premium ? " (premium)" : ""
        }.`
      : `La mejor en general (USD ${best.priceUsd}) es ${stopsLabel(best.stops)}.`;

  return `${cheapPart} ${bestPart}${layover}${contextPart(fs.priceContext)}`;
}

/** Frase de la escala más corta, solo si es otra opción que la más barata y tiene escala. */
function layoverPart(fs: FactSheet): string {
  const s = fs.shortestLayover;
  if (!s || !fs.cheapest || s.id === fs.cheapest.id || !s.longestLayoverMinutes) return "";
  return ` La de escala más corta espera ${durationLabel(s.longestLayoverMinutes)} y cuesta USD ${s.priceUsd}.`;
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
    for (const m of [p.durationMinutes, p.longestLayoverMinutes]) {
      if (typeof m !== "number") continue;
      allow.add(m);
      allow.add(Math.floor(m / 60));
      allow.add(m % 60);
    }
  };
  add(fs.cheapest);
  add(fs.cheapestWithBaggage);
  add(fs.bestOverall);
  add(fs.bestValue);
  add(fs.bestSchedule);
  add(fs.shortestLayover ?? null);

  // Deltas relativos entre opciones (diferencias de precio y duración comparadas por la IA)
  const picks = [
    fs.cheapest,
    fs.cheapestWithBaggage,
    fs.bestOverall,
    fs.bestValue,
    fs.bestSchedule,
    fs.shortestLayover ?? null,
  ].filter((p): p is FactPick => p !== null);

  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      const p1 = picks[i];
      const p2 = picks[j];
      allow.add(Math.abs(p1.priceUsd - p2.priceUsd));
      if (typeof p1.durationMinutes === "number" && typeof p2.durationMinutes === "number") {
        const dDiff = Math.abs(p1.durationMinutes - p2.durationMinutes);
        allow.add(dDiff);
        allow.add(Math.floor(dDiff / 60));
        allow.add(dDiff % 60);
      }
    }
  }

  // F7: los números del contexto histórico también son citables (y solo esos).
  if (fs.priceContext) {
    for (const n of allowedContextNumbers(fs.priceContext)) allow.add(n);
  }
  return allow;
}

/**
 * ¿Todos los números del texto están permitidos? Extrae runs de dígitos (quitando
 * separadores de miles e identificadores alfanuméricos) y verifica cada uno contra `allowed`.
 * Si aparece uno no permitido → false (el llamador cae al fallback). Conservador a propósito:
 * preferir fallback correcto antes que arriesgar un número inventado.
 */
export function validateNumbers(text: string, allowed: Set<number>): boolean {
  return numbersInText(text).every((n) => allowed.has(n));
}

/** Los números que `validateNumbers` verifica en un texto (sin ids ni separadores de miles). */
export function numbersInText(text: string): number[] {
  // Ignora identificadores alfanuméricos como códigos de vuelo o modelos (f1, CM952, A320, B737)
  const textNoIds = text.replace(/\b[A-Za-z]+\d+\b|\b\d+[A-Za-z]+\b/g, "");
  const cleaned = textNoIds.replace(/[.,](?=\d{3}\b)/g, ""); // quita separadores de miles
  return (cleaned.match(/\b\d+\b/g) ?? []).map(Number);
}
