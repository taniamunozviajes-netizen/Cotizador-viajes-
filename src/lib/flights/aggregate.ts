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
import { createPool } from "@/lib/concurrency";
import { ApiError } from "@/lib/errors";
import type { FlightSearcher } from "./cheapest";
import {
  isCircuitOpen,
  recordProviderCall,
  type ProviderStatus,
} from "./metrics";
import { flightCacheKey } from "./request";
import { isCallerAbort, throwIfAborted } from "./searchContext";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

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

/** Error interno para señalar timeout del agregador (distinto del error del proveedor). */
export class AggregateTimeout extends Error {
  constructor(message = "Timeout en búsqueda de proveedor") {
    super(message);
    this.name = "AggregateTimeout";
  }
}

/** Corre `fn` con un límite de tiempo y AbortController real que cancela el fetch subyacente. */
export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  parentSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new AggregateTimeout(`Timeout de agregación superó ${ms}ms`));
  }, ms);

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Cancelado por el llamador"));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      throw parentSignal.reason ?? new Error("Cancelado por el llamador");
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    return await fn(controller.signal);
  } catch (err) {
    if (controller.signal.aborted) {
      if (parentSignal?.aborted) throw parentSignal.reason;
      throw new AggregateTimeout(`Timeout de agregación superó ${ms}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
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
 * timeout + circuit-breaker + métricas por proveedor y pool de concurrencia.
 */
export function aggregateSearcher(
  providers: FlightProvider[],
  opts: AggregateOptions,
): FlightSearcher {
  const bookableTimeout = opts.bookableTimeoutMs ?? 30_000;
  const referenceTimeout = opts.referenceTimeoutMs ?? 90_000;
  const pool = createPool(opts.maxConcurrency ?? 6);

  return {
    async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
      throwIfAborted(ctx?.signal);
      const settled = await Promise.allSettled(
        providers.map((p) =>
          pool(async () => {
            // Circuito abierto: se saltea (no se llama), se registra y no aporta.
            if (isCircuitOpen(p.id)) {
              recordProviderCall(p.id, "skipped", null);
              return [] as FlightResult[];
            }
            const ttl = p.bookable ? opts.bookableTtlMs : opts.referenceTtlMs;
            const timeout = p.bookable ? bookableTimeout : referenceTimeout;
            const started = Date.now();
            try {
              // El signal que recibe el provider se aborta por timeout O por el llamador:
              // en ambos casos se corta el fetch real, no solo la espera.
              const results = await withTimeout(
                (signal) =>
                  cached(`${p.id}|${flightCacheKey(params)}`, ttl, () =>
                    p.search(params, { ...ctx, signal }),
                  ),
                timeout,
                ctx?.signal,
              );
              recordProviderCall(
                p.id,
                results.length > 0 ? "ok" : "empty",
                Date.now() - started,
                null,
                undefined,
                // Reservable: "sin vuelos" es una respuesta válida, no un síntoma de bloqueo.
                { emptyOpensCircuit: !p.bookable },
              );
              return results;
            } catch (err) {
              // Cancelación del llamador: no es una falla del proveedor, no alimenta el breaker.
              if (isCallerAbort(err, ctx?.signal)) throw err;
              recordProviderCall(
                p.id,
                statusFromError(err),
                Date.now() - started,
                errorMessage(err),
              );
              throw err; // allSettled lo captura; no rompe a los demás
            }
          }, { signal: ctx?.signal }),
        ),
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
