/**
 * opportunity — detección DETERMINISTA de "oportunidad" de precio (Fase 1).
 *
 * Dada la distribución de precios de una ventana (las celdas de una grilla, o los
 * campeones de un research), marca un precio como OPORTUNIDAD si está anormalmente
 * bajo respecto de esa misma ventana. Regla (dura, sin IA):
 *
 *   oportunidad  ⇔  value ≤ p25(ventana)  Y  value ≤ mediana · (1 − minBelowMedian)
 *
 * Las dos condiciones juntas evitan falsos positivos cuando la ventana es plana
 * (ahí p25 ≈ mediana y `belowMedian` ≈ 0 → no dispara). Requiere un mínimo de puntos
 * para que el percentil tenga sentido. El número lo produce el motor; la IA SOLO lo
 * comunica (no decide qué es oportunidad).
 */

export interface OpportunityOptions {
  /** Mínimo de precios en la ventana para evaluar (si hay menos, nunca es oportunidad). */
  minPoints?: number;
  /** Corte de percentil (0..1). Default p25. */
  percentileCut?: number;
  /** Cuánto por debajo de la mediana, como fracción. Default 0.10 (10%). */
  minBelowMedian?: number;
}

export interface OpportunitySignal {
  /** true si el precio es una oportunidad vs. su ventana. */
  opportunity: boolean;
  /** Fracción de la ventana con precio ≤ value (percentil del value), en [0..1]. */
  percentile: number;
  /** (mediana − value) / mediana, recortado a ≥0. 0.2 = 20% bajo la mediana. */
  belowMedianFraction: number;
}

const DEFAULTS: Required<OpportunityOptions> = {
  minPoints: 4,
  percentileCut: 0.25,
  minBelowMedian: 0.1,
};

/** Cuantil (interpolado) de un array YA ordenado asc. q en [0..1]. */
export function quantileSorted(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return NaN;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = (sortedAsc.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo];
  const frac = pos - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

/**
 * Evalúa si `value` es una oportunidad dentro de `windowValues` (la distribución de
 * referencia, que puede o no incluir a `value`). Puro y determinista.
 */
export function detectOpportunity(
  windowValues: number[],
  value: number,
  opts: OpportunityOptions = {},
): OpportunitySignal {
  const { minPoints, percentileCut, minBelowMedian } = { ...DEFAULTS, ...opts };
  const clean = windowValues.filter((v) => Number.isFinite(v) && v > 0);
  const none: OpportunitySignal = { opportunity: false, percentile: 1, belowMedianFraction: 0 };
  if (!Number.isFinite(value) || value <= 0 || clean.length < minPoints) return none;

  const sorted = [...clean].sort((a, b) => a - b);
  const p25 = quantileSorted(sorted, percentileCut);
  const median = quantileSorted(sorted, 0.5);
  const atOrBelow = sorted.filter((v) => v <= value).length;
  const percentile = atOrBelow / sorted.length;
  const belowMedianFraction = median > 0 ? Math.max(0, (median - value) / median) : 0;

  const opportunity = value <= p25 && belowMedianFraction >= minBelowMedian;
  return { opportunity, percentile, belowMedianFraction };
}

/**
 * Marca oportunidades sobre un conjunto de precios, cada uno evaluado contra TODA la
 * ventana. Devuelve una señal por índice (alineada al input). Útil para anotar una
 * grilla o una lista de campeones de una pasada.
 */
export function opportunitySignals(
  values: Array<number | null | undefined>,
  opts: OpportunityOptions = {},
): OpportunitySignal[] {
  const window = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  return values.map((v) =>
    typeof v === "number" ? detectOpportunity(window, v, opts) : { opportunity: false, percentile: 1, belowMedianFraction: 0 },
  );
}
