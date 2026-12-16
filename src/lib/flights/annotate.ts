/**
 * Anotación central de procedencia + USD sobre los resultados de vuelo (Fase F1).
 *
 * Punto ÚNICO donde cada `FlightResult` recibe:
 *   - procedencia rica: `provenance` (PriceProvenance) con origen, mercado, POS,
 *     moneda, timestamp, USD normalizado y advertencias;
 *   - campos espejo de compatibilidad (`priceUsd`, `kind`, `confidence`, `fetchedAt`);
 *   - grabación no bloqueante en histórico de observaciones de precios (.metrics/price-history.jsonl).
 *
 * Se aplica decorando cada proveedor en el registry (`withAnnotations`), así
 * ningún provider tiene que saber de esto y TODOS los caminos (búsqueda principal,
 * calendar/matrix/discovery vía cachedSearcher) quedan cubiertos. NUNCA lo hace la IA.
 */

import { getFxTable, convertToUsd, type FxTable } from "@/lib/pricing/fx";
import { createProvenance, type PriceProvenance } from "./provenance";
import { priceHistoryStore } from "./priceHistory";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

/**
 * Anota UN resultado con procedencia + USD. PURO (recibe `bookable`, `table`,
 * `now` y `params` por parámetro; testeable sin config ni reloj real).
 */
export function annotateResult(
  r: FlightResult,
  bookable: boolean,
  table: FxTable,
  now: number = Date.now(),
  params?: Partial<FlightSearchParams>,
): FlightResult {
  const fx = convertToUsd(table, r.price, r.currency, now);
  const isUsd = (r.currency || "").trim().toUpperCase() === "USD";
  const market = params?.market || r.provenance?.market || "AR";
  const kind = r.kind ?? r.provenance?.kind ?? (bookable ? "sellable" : "reference");
  const confidence =
    r.confidence ?? r.provenance?.confidence ?? (bookable ? "confirmed" : "estimated");
  const isoNow = new Date(now).toISOString();

  const baseProvenance: PriceProvenance = r.provenance ?? createProvenance({
    provider: r.provider,
    market,
    currency: r.currency,
    kind,
    confidence,
    requestId: params?.requestId,
    fetchedAt: r.fetchedAt ?? isoNow,
  });

  const provenance: PriceProvenance =
    baseProvenance.usd.amount != null
      ? {
          ...baseProvenance,
          conditions: baseProvenance.conditions ?? r.conditions,
        }
      : {
          ...baseProvenance,
          market: baseProvenance.market || market,
          requestId: baseProvenance.requestId ?? params?.requestId,
          conditions: baseProvenance.conditions ?? r.conditions,
          usd: {
            amount: fx.amountUsd,
            rate: fx.rate,
            asOf: fx.asOf,
            stale: fx.stale,
            normalizedFrom: isUsd ? undefined : fx.currency,
          },
        };

  return {
    ...r,
    provenance,
    fetchedAt: r.fetchedAt ?? provenance.fetchedAt,
    kind,
    confidence,
    priceUsd: fx.amountUsd,
    fxRate: fx.rate,
    fxAsOf: fx.asOf,
    fxStale: fx.stale,
    currencyNormalizedFrom: isUsd ? undefined : fx.currency,
  };
}

/** Marca de "este provider ya anota sus resultados". */
const ANNOTATED = Symbol.for("cotizador.flights.annotated");

/** true si el provider ya está envuelto con `withAnnotations`. */
export function isAnnotated(provider: FlightProvider): boolean {
  return (provider as unknown as Record<symbol, unknown>)[ANNOTATED] === true;
}

/**
 * Decora un proveedor para que anote TODOS sus resultados. Preserva
 * id/label/bookable/capabilities/getBookingLinks; solo envuelve `search`.
 */
export function withAnnotations(provider: FlightProvider): FlightProvider {
  // Idempotente: anotar dos veces registraba cada observación dos veces en el
  // histórico de precios (y sesgaba los percentiles de "¿es buen precio?").
  if (isAnnotated(provider)) return provider;
  const wrapped: FlightProvider = {
    ...provider,
    async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
      const table = getFxTable();
      const now = Date.now();
      const results = await provider.search(params, ctx);
      const annotated = results.map((r) =>
        annotateResult(r, provider.bookable, table, now, params),
      );
      // Registra observaciones para histórico de precios (no bloquea)
      priceHistoryStore.recordFlights(annotated, params.market);
      return annotated;
    },
    getBookingLinks: provider.getBookingLinks
      ? (ref: string, ctx?: FlightSearchParams) => provider.getBookingLinks!(ref, ctx)
      : undefined,
  };
  return Object.assign(wrapped, { [ANNOTATED]: true });
}
