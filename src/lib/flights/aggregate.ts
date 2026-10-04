/**
 * Agregación multi-proveedor de vuelos (con resiliencia y métricas — Fase 3).
 *
 * Construye un `FlightSearcher` que, para un combo de búsqueda dado, consulta a
 * varios proveedores en paralelo y concatena sus resultados. Cada proveedor pasa
 * por la cadena común (`guardedSearcher`, ver providerRuntime.ts):
 *   - se cachea por separado (clave = providerId + cacheKey), con TTL más largo
 *     para las fuentes de referencia,
 *   - tiene un TIMEOUT propio (uno colgado no bloquea a los demás),
 *   - se saltea si su CIRCUITO está abierto (falló seguido), y
 *   - registra MÉTRICAS (status tipado + latencia) para el semáforo/panel.
 *
 * Tolera fallos por proveedor (allSettled): si uno falla, se ignora y se devuelven
 * los demás. El dedupe y el orden final los hace runMultiSearch.
 */

import { createPool } from "@/lib/concurrency";
import type { FlightSearcher } from "./cheapest";
import { guardedSearcher } from "./providerRuntime";
import { throwIfAborted } from "./searchContext";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

export { AggregateTimeout, withTimeout } from "./providerRuntime";

export interface AggregateOptions {
  /** TTL de cache para proveedores reservables (ms). */
  bookableTtlMs: number;
  /** TTL de cache para fuentes de referencia (ms). */
  referenceTtlMs: number;
  /** Timeout por proveedor (ms). Default 30s reservable / 90s referencia. */
  bookableTimeoutMs?: number;
  referenceTimeoutMs?: number;
  /** Límite de llamadas concurrentes activas (pool). Default 6. */
  maxConcurrency?: number;
}

/**
 * Devuelve un FlightSearcher que abanica el `search` sobre `providers`, con
 * timeout + circuit-breaker + métricas por proveedor y pool de concurrencia.
 */
export function aggregateSearcher(
  providers: FlightProvider[],
  opts: AggregateOptions,
): FlightSearcher {
  const pool = createPool(opts.maxConcurrency ?? 6);
  const guarded = providers.map((p) =>
    guardedSearcher(p, {
      ttlMs: p.bookable ? opts.bookableTtlMs : opts.referenceTtlMs,
      timeoutMs: p.bookable ? opts.bookableTimeoutMs : opts.referenceTimeoutMs,
    }),
  );

  return {
    async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
      throwIfAborted(ctx?.signal);
      const settled = await Promise.allSettled(
        guarded.map((g) => pool(() => g.search(params, ctx), { signal: ctx?.signal })),
      );
      throwIfAborted(ctx?.signal);
      const out: FlightResult[] = [];
      for (const s of settled) {
        if (s.status === "fulfilled") out.push(...s.value);
      }
      return out;
    },
  };
}
