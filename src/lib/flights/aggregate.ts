/**
 * Agregación multi-proveedor de vuelos (con resiliencia y métricas — Fase 3).
 *
 * Construye un `FlightSearcher` que, para un combo de búsqueda dado, consulta a
 * varios proveedores en paralelo y concatena sus resultados. Cada proveedor:
 *   - se cachea por separado (clave = providerId + cacheKey), con TTL más largo
 *     para las fuentes de referencia,
 *   - tiene un TIMEOUT propio (uno colgado no bloquea a los demás),
 *   - se saltea si su CIRCUITO está abierto (falló seguido), y
 *   - registra MÉTRICAS (status tipado + latencia) para el semáforo/panel.
 *
 * Tolera fallos por proveedor (allSettled): si uno falla, se ignora y se devuelven
 * los demás. El dedupe y el orden final los hace runMultiSearch.
 */

import { cached } from "@/lib/cache";
import { ApiError } from "@/lib/errors";
import type { FlightSearcher } from "./cheapest";
import {
  isCircuitOpen,
  recordProviderCall,
  type ProviderStatus,
} from "./metrics";
import { flightCacheKey } from "./request";
import type { FlightProvider, FlightResult, FlightSearchParams } from "./types";

export interface AggregateOptions {
  /** TTL de cache para proveedores reservables (ms). */
  bookableTtlMs: number;
  /** TTL de cache para fuentes de referencia (ms). */
  referenceTtlMs: number;
  /** Timeout por proveedor (ms). Default 30s reservable / 90s referencia. */
  bookableTimeoutMs?: number;
  referenceTimeoutMs?: number;
}

/** Error interno para señalar timeout del agregador (distinto del error del proveedor). */
class AggregateTimeout extends Error {}

/** Corre `fn` con un límite de tiempo; rechaza con AggregateTimeout si se pasa. */
function withTimeout<T>(fn: () => Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AggregateTimeout()), ms);
    fn().then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Clasifica un error en un status tipado para métricas. */
function statusFromError(err: unknown): ProviderStatus {
  if (err instanceof AggregateTimeout) return "timeout";
  if (err instanceof ApiError) {
    if (err.code === "rate_limit") return "rate_limited";
    if (err.code === "sidecar_unreachable" || err.code === "network_error") return "error";
  }
  const name = (err as { name?: string })?.name;
  if (name === "AbortError") return "timeout";
  return "error";
}

function errorMessage(err: unknown): string {
  if (err instanceof AggregateTimeout) return "timeout";
  if (err instanceof Error) return err.message.slice(0, 200);
  return String(err).slice(0, 200);
}

/**
 * Devuelve un FlightSearcher que abanica el `search` sobre `providers`, con
 * timeout + circuit-breaker + métricas por proveedor.
 */
export function aggregateSearcher(
  providers: FlightProvider[],
  opts: AggregateOptions,
): FlightSearcher {
  const bookableTimeout = opts.bookableTimeoutMs ?? 30_000;
  const referenceTimeout = opts.referenceTimeoutMs ?? 90_000;

  return {
    async search(params: FlightSearchParams): Promise<FlightResult[]> {
      const settled = await Promise.allSettled(
        providers.map(async (p) => {
          // Circuito abierto: se saltea (no se llama), se registra y no aporta.
          if (isCircuitOpen(p.id)) {
            recordProviderCall(p.id, "skipped", null);
            return [] as FlightResult[];
          }
          const ttl = p.bookable ? opts.bookableTtlMs : opts.referenceTtlMs;
          const timeout = p.bookable ? bookableTimeout : referenceTimeout;
          const started = Date.now();
          try {
            const results = await withTimeout(
              () => cached(`${p.id}|${flightCacheKey(params)}`, ttl, () => p.search(params)),
              timeout,
            );
            recordProviderCall(
              p.id,
              results.length > 0 ? "ok" : "empty",
              Date.now() - started,
            );
            return results;
          } catch (err) {
            recordProviderCall(
              p.id,
              statusFromError(err),
              Date.now() - started,
              errorMessage(err),
            );
            throw err; // allSettled lo captura; no rompe a los demás
          }
        }),
      );
      const out: FlightResult[] = [];
      for (const s of settled) {
        if (s.status === "fulfilled") out.push(...s.value);
      }
      return out;
    },
  };
}
