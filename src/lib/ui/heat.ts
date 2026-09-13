/**
 * Rampa de "calor" compartida por la grilla salida × duración, la matriz ida × vuelta
 * y el calendario. PURO.
 *
 * Por qué (auditoría sección M.1): las tres grillas bandeaban por TERCILES DEL RANGO
 * con tokens casi idénticos (3 valores RGB de diferencia), así que un solo outlier
 * caro aplanaba todo el mapa. Acá: 5 bandas por CUANTIL (cada banda tiene la misma
 * cantidad de celdas), monótonas, 1 = más barato. El mínimo se marca aparte (anillo),
 * sin salirse de la rampa.
 */

export type HeatLevel = 1 | 2 | 3 | 4 | 5;

export interface HeatScale {
  /** Banda de un precio (1 = más barato … 5 = más caro). */
  level: (price: number) => HeatLevel;
  min: number;
  median: number;
  max: number;
  /** Cortes superiores de las bandas 1..4 (la 5 es el resto). */
  cuts: number[];
  count: number;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Escala por cuantiles para un conjunto de precios (ignora no finitos). */
export function heatScale(prices: number[], bands = 5): HeatScale {
  const sorted = prices.filter((p) => Number.isFinite(p)).sort((a, b) => a - b);
  const cuts = Array.from({ length: bands - 1 }, (_, i) => quantile(sorted, (i + 1) / bands));
  const min = sorted[0] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  return {
    min,
    max,
    median: quantile(sorted, 0.5),
    cuts,
    count: sorted.length,
    level(price: number): HeatLevel {
      // Todos iguales (o un solo precio): banda 1, no hay calor que mostrar.
      if (max === min) return 1;
      let band = 1;
      for (const c of cuts) {
        if (price > c) band++;
      }
      return Math.min(5, band) as HeatLevel;
    },
  };
}
