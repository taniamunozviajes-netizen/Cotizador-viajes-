/**
 * Las combinaciones más baratas de una grilla, en la forma que consume la IA
 * (`/api/ai/grid-chat`) y el gráfico que la fundamenta. PURO.
 * (Movido desde GridInsight en F10: ahora lo usa también el copiloto unificado.)
 */

import type { DiscoveryGrid } from "@/lib/flights/discovery";
import type { GridOption } from "./explainGrid";

/** Valor USD comparable de una celda (mismo criterio que el motor). */
export function cellUsd(c: { price: number | null; priceUsd?: number | null; currency: string | null }): number | null {
  if (typeof c.priceUsd === "number") return c.priceUsd;
  if (c.price === null) return null;
  const cur = (c.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? c.price : null;
}

/** Las N combinaciones más baratas, ordenadas por precio. */
export function topGridOptions(grid: DiscoveryGrid, n = 6): GridOption[] {
  return grid.cells
    .map((c) => ({ c, usd: cellUsd(c) }))
    .filter((x): x is { c: (typeof grid.cells)[number]; usd: number } => typeof x.usd === "number")
    .sort((a, b) => a.usd - b.usd)
    .slice(0, n)
    .map(({ c, usd }) => ({
      departureDate: c.departureDate,
      returnDate: c.returnDate,
      nights: c.nights,
      priceUsd: usd,
      stops: c.stops ?? 0,
      durationMinutes: c.durationMinutes ?? null,
      confidence: c.confidence ?? null,
    }));
}
