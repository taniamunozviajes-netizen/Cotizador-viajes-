/**
 * Motor de scoring multi-criterio (Fase F1) — DETERMINISTA y reproducible.
 *
 * Dado un conjunto de candidatos (ya normalizados a USD) y un `PreferenceProfile`
 * (pesos + restricciones):
 *   1) FILTRA por restricciones duras (elimina, no pondera);
 *   2) calcula un SUB-SCORE 0..1 por criterio (1 = mejor) normalizando sobre el
 *      conjunto (min-max), todo en USD;
 *   3) combina con los pesos (Σ pesoᵢ·subScoreᵢ) → score global 0..1;
 *   4) produce rankings NOMBRADOS y reproducibles: Cheapest, Best Value,
 *      Best Schedule, Shortest Layover y Best Overall (argmax bajo el perfil activo).
 *
 * "Best Overall" NO es una opinión de la IA: es el argmax del score. La IA solo lo
 * EXPLICA después. El precio sigue siendo fundamental (peso alto por defecto) y la
 * más barata siempre queda expuesta con su delta; una opción cara se marca "premium"
 * (cap +25%) y no se autoselecciona.
 */

import type {
  Criterion,
  PreferenceProfile,
  RankingResult,
  ScoreCandidate,
  ScoredCandidate,
  ScoreOptions,
  Weights,
} from "./types";
import { totalBudgetProfile } from "./budget";
import {
  DEFAULT_PREMIUM_UPLIFT,
  SCHEDULE_WEIGHTS,
  VALUE_WEIGHTS,
} from "./weights";

/** Criterios base (siempre presentes para vuelos). `hotel` se suma si hay paquete. */
const BASE_CRITERIA: Criterion[] = ["price", "duration", "stops", "schedule"];

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** Normaliza "más bajo = mejor" a 0..1 (min→1, max→0). Rango nulo → 1. */
function invNorm(v: number, min: number, max: number): number {
  if (max <= min) return 1;
  return clamp01((max - v) / (max - min));
}

/** ¿El candidato pasa las restricciones duras? Un límite ausente no filtra; una
 *  señal ausente en el candidato no puede violar el límite (no se filtra por falta de dato). */
export function passesConstraints(c: ScoreCandidate, p: PreferenceProfile): boolean {
  const k = p.constraints;
  if (!k) return true;
  if (typeof k.maxStops === "number" && c.stops > k.maxStops) return false;
  if (typeof k.budgetUsdMax === "number" && c.priceUsd > k.budgetUsdMax) return false;
  if (
    typeof k.maxLayoverHours === "number" &&
    typeof c.longestLayoverHours === "number" &&
    c.longestLayoverHours > k.maxLayoverHours
  ) {
    return false;
  }
  if (k.noSelfTransfer && c.selfTransfer) return false;
  if (k.noOvernight && c.overnight) return false;
  return true;
}

interface Ranges {
  priceMin: number;
  priceMax: number;
  durMin: number;
  durMax: number;
  stopsMin: number;
  stopsMax: number;
  hotelPriceMin: number;
  hotelPriceMax: number;
  hotelApplies: boolean;
}

function computeRanges(cs: ScoreCandidate[]): Ranges {
  const prices = cs.map((c) => c.priceUsd);
  const durs = cs.map((c) => c.durationMinutes).filter((x): x is number => typeof x === "number");
  const stops = cs.map((c) => c.stops);
  const hotelPrices = cs
    .map((c) => c.hotelPriceUsd)
    .filter((x): x is number => typeof x === "number");
  const hotelApplies = cs.some(
    (c) => typeof c.hotelStars === "number" || typeof c.hotelPriceUsd === "number",
  );
  return {
    priceMin: Math.min(...prices),
    priceMax: Math.max(...prices),
    durMin: durs.length ? Math.min(...durs) : 0,
    durMax: durs.length ? Math.max(...durs) : 0,
    stopsMin: Math.min(...stops),
    stopsMax: Math.max(...stops),
    hotelPriceMin: hotelPrices.length ? Math.min(...hotelPrices) : 0,
    hotelPriceMax: hotelPrices.length ? Math.max(...hotelPrices) : 0,
    hotelApplies,
  };
}

/** Sub-scores 0..1 por criterio para un candidato (1 = mejor). Neutral 0.5 si falta señal. */
function subScoresOf(c: ScoreCandidate, r: Ranges): Partial<Record<Criterion, number>> {
  const s: Partial<Record<Criterion, number>> = {
    price: invNorm(c.priceUsd, r.priceMin, r.priceMax),
    duration:
      typeof c.durationMinutes === "number"
        ? invNorm(c.durationMinutes, r.durMin, r.durMax)
        : 0.5,
    stops: invNorm(c.stops, r.stopsMin, r.stopsMax),
    schedule: clamp01(1 - (c.overnight ? 0.4 : 0) - (c.selfTransfer ? 0.5 : 0)),
  };
  if (r.hotelApplies) {
    const starsNorm = typeof c.hotelStars === "number" ? clamp01(c.hotelStars / 5) : 0.5;
    const priceNorm =
      typeof c.hotelPriceUsd === "number"
        ? invNorm(c.hotelPriceUsd, r.hotelPriceMin, r.hotelPriceMax)
        : 0.5;
    s.hotel = 0.5 * starsNorm + 0.5 * priceNorm;
  }
  if (typeof c.riskLevel === "number") {
    // 0 = sin riesgo → 1 (mejor); 1 = riesgo máximo → 0 (peor). Se invierte.
    s.risk = clamp01(1 - c.riskLevel);
  }
  return s;
}

/**
 * Combina sub-scores con pesos. Restringe a los criterios presentes en `subScores`
 * y RE-NORMALIZA los pesos sobre ellos (así "hotel" no penaliza a los vuelos solos).
 * Si la suma de pesos aplicables es 0, usa pesos iguales.
 */
export function weightedOverall(
  subScores: Partial<Record<Criterion, number>>,
  weights: Weights,
): number {
  const criteria = (Object.keys(subScores) as Criterion[]).filter(
    (k) => typeof subScores[k] === "number",
  );
  if (criteria.length === 0) return 0;
  let sumW = 0;
  for (const k of criteria) sumW += Math.max(0, weights[k] ?? 0);
  if (sumW <= 0) {
    // Sin pesos válidos: promedio simple (equipeso).
    return criteria.reduce((a, k) => a + (subScores[k] as number), 0) / criteria.length;
  }
  let acc = 0;
  for (const k of criteria) acc += (Math.max(0, weights[k] ?? 0) / sumW) * (subScores[k] as number);
  return acc;
}

/** Argmax por `key`, determinista ante empates (desempata por priceUsd asc, luego id). */
function argmaxBy(
  items: ScoredCandidate[],
  key: (x: ScoredCandidate) => number,
): ScoredCandidate | null {
  let best: ScoredCandidate | null = null;
  let bestK = -Infinity;
  for (const it of items) {
    const k = key(it);
    if (
      best === null ||
      k > bestK ||
      (k === bestK &&
        (it.candidate.priceUsd < best.candidate.priceUsd ||
          (it.candidate.priceUsd === best.candidate.priceUsd &&
            it.candidate.id < best.candidate.id)))
    ) {
      best = it;
      bestK = k;
    }
  }
  return best;
}

/**
 * Scorea y rankea. PURO. Filtra por restricciones, normaliza a sub-scores, calcula
 * el score bajo el perfil activo y produce los 4 rankings nombrados.
 */
export function score(
  candidates: ScoreCandidate[],
  profile: PreferenceProfile,
  opts: ScoreOptions = {},
): RankingResult {
  const uplift = opts.premiumUplift ?? DEFAULT_PREMIUM_UPLIFT;
  // El presupuesto por persona se compara como total del grupo (el precio lo es).
  const filterProfile = totalBudgetProfile(profile, opts.payingPax ?? 1);
  const considered = candidates.filter((c) => passesConstraints(c, filterProfile));
  const filteredOutCount = candidates.length - considered.length;

  if (considered.length === 0) {
    return {
      ranked: [],
      cheapest: null,
      cheapestWithBaggage: null,
      bestValue: null,
      bestSchedule: null,
      shortestLayover: null,
      bestOverall: null,
      consideredCount: 0,
      filteredOutCount,
      baseCurrency: "USD",
    };
  }

  const ranges = computeRanges(considered);
  const cheapestUsd = ranges.priceMin;

  // Sub-scores una sola vez; los 3 perfiles reusan los mismos sub-scores.
  const scored: ScoredCandidate[] = considered.map((c) => {
    const subScores = subScoresOf(c, ranges);
    return {
      candidate: c,
      subScores,
      overall: weightedOverall(subScores, profile.weights),
      deltaVsCheapestUsd: Math.round((c.priceUsd - cheapestUsd) * 100) / 100,
      premium: c.priceUsd > cheapestUsd * (1 + uplift),
    };
  });

  const ranked = [...scored].sort(
    (a, b) =>
      b.overall - a.overall ||
      a.candidate.priceUsd - b.candidate.priceUsd ||
      (a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0),
  );

  const cheapest = argmaxBy(scored, (x) => -x.candidate.priceUsd);
  const cheapestWithBaggage =
    argmaxBy(
      scored.filter((x) => x.candidate.hasCheckedBag),
      (x) => -x.candidate.priceUsd,
    ) ?? null;
  const bestOverall = argmaxBy(scored, (x) => x.overall);
  const bestValue = argmaxBy(scored, (x) => weightedOverall(x.subScores, VALUE_WEIGHTS));
  const bestSchedule = argmaxBy(scored, (x) => weightedOverall(x.subScores, SCHEDULE_WEIGHTS));
  // Escala más corta: la "escala más larga" ascendente (argmax del negativo), y a
  // igual espera gana el más barato (lo resuelve argmaxBy). Sin dato, no participa.
  const shortestLayover = argmaxBy(
    scored.filter((x) => typeof x.candidate.longestLayoverHours === "number"),
    (x) => -(x.candidate.longestLayoverHours as number),
  );

  return {
    ranked,
    cheapest,
    cheapestWithBaggage,
    bestValue,
    bestSchedule,
    shortestLayover,
    bestOverall,
    consideredCount: considered.length,
    filteredOutCount,
    baseCurrency: "USD",
  };
}
