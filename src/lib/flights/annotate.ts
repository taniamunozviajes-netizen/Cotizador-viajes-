/**
 * Anotación central de procedencia + USD sobre los resultados de vuelo (Fase F0).
 *
 * Punto ÚNICO donde cada `FlightResult` recibe:
 *   - procedencia: `fetchedAt`, `kind` (sellable|reference), `confidence`
 *     (confirmed|estimated), derivadas de si el proveedor es reservable;
 *   - normalización a USD: `priceUsd` + trazabilidad (`fxRate`, `fxAsOf`,
 *     `fxStale`, `currencyNormalizedFrom`), vía la tabla FX determinista.
 *
 * Se aplica decorando cada proveedor en el registry (`withAnnotations`), así
 * ningún provider tiene que saber de esto y TODOS los caminos (búsqueda principal,
 * calendar/matrix/discovery vía cachedSearcher) quedan cubiertos. NUNCA lo hace la IA.
 */

import { getFxTable, convertToUsd, type FxTable } from "@/lib/pricing/fx";
import type { FlightProvider, FlightResult, FlightSearchParams } from "./types";

/**
 * Anota UN resultado con procedencia + USD. PURO (recibe `bookable`, `table` y
 * `now` por parámetro; testeable sin config ni reloj real). No pisa campos ya
 * presentes de procedencia si el provider los seteó explícitamente.
 */
export function annotateResult(
  r: FlightResult,
  bookable: boolean,
  table: FxTable,
  now: number = Date.now(),
): FlightResult {
  const fx = convertToUsd(table, r.price, r.currency, now);
  const isUsd = (r.currency || "").trim().toUpperCase() === "USD";
  return {
    ...r,
    fetchedAt: r.fetchedAt ?? new Date(now).toISOString(),
    kind: r.kind ?? (bookable ? "sellable" : "reference"),
    confidence: r.confidence ?? (bookable ? "confirmed" : "estimated"),
    priceUsd: fx.amountUsd,
    fxRate: fx.rate,
    fxAsOf: fx.asOf,
    fxStale: fx.stale,
    currencyNormalizedFrom: isUsd ? undefined : fx.currency,
  };
}

/**
 * Decora un proveedor para que anote TODOS sus resultados. Preserva
 * id/label/bookable/capabilities/getBookingLinks; solo envuelve `search`.
 */
export function withAnnotations(provider: FlightProvider): FlightProvider {
  return {
    ...provider,
    async search(params: FlightSearchParams): Promise<FlightResult[]> {
      const table = getFxTable();
      const now = Date.now();
      const results = await provider.search(params);
      return results.map((r) => annotateResult(r, provider.bookable, table, now));
    },
    getBookingLinks: provider.getBookingLinks
      ? (ref: string, ctx?: FlightSearchParams) => provider.getBookingLinks!(ref, ctx)
      : undefined,
  };
}
