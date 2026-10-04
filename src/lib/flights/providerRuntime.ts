/**
 * Runtime común de una búsqueda a un proveedor: la MISMA cadena para la búsqueda
 * principal (agregador) y para las búsquedas por fecha (grilla, verificación):
 *
 *   anotación (idempotente) → cache + dedupe en vuelo → breaker + métricas →
 *   timeout que cancela → [hoja: log por llamada + request real]
 *
 * Antes cada camino tenía su mitad: el agregador hacía breaker/métricas/timeout y
 * el buscador por fecha solo cache. Las verificaciones de la grilla no figuraban
 * en el semáforo ni tenían timeout propio.
 */

import { cached } from "@/lib/cache";
import { cachedPersistent } from "@/lib/persistentCache";
import { ApiError } from "@/lib/errors";
import { withAnnotations } from "./annotate";
import type { FlightSearcher } from "./cheapest";
import { isCircuitOpen, recordProviderCall, type ProviderStatus } from "./metrics";
import { flightCacheKey } from "./request";
import { isCallerAbort, throwIfAborted } from "./searchContext";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

/** Timeout por defecto de una búsqueda: reservable / referencia. */
export const BOOKABLE_SEARCH_TIMEOUT_MS = 30_000;
export const REFERENCE_SEARCH_TIMEOUT_MS = 90_000;

/** Error interno para señalar timeout del runtime (distinto del error del proveedor). */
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
export function statusFromError(err: unknown): ProviderStatus {
  if (err instanceof AggregateTimeout) return "timeout";
  if (err instanceof ApiError) {
    if (err.code === "timeout") return "timeout";
    if (err.code === "rate_limit") return "rate_limited";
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

export interface GuardOptions {
  /** TTL del cache de esta búsqueda (ms). */
  ttlMs: number;
  /** Timeout (ms). Default 30 s reservable / 90 s referencia. */
  timeoutMs?: number;
  /** true = cache en memoria + disco (sobrevive reinicios); false = solo memoria. */
  persistent?: boolean;
  /**
   * ¿Saltear la llamada si el circuito del proveedor está abierto? La búsqueda
   * principal sí (default). Los fan-out por fecha pasan false: registran en el
   * semáforo pero no dejan celdas vacías por un circuito abierto.
   */
  honorCircuit?: boolean;
}

/**
 * Envuelve un proveedor con la cadena común. Devuelve un buscador que:
 * - con el circuito abierto (y `honorCircuit`), no llama y devuelve [];
 * - sirve de cache o comparte la carga en vuelo;
 * - registra ok / empty / timeout / error con su latencia;
 * - corta el fetch real al vencer el timeout o si el llamador cancela (una
 *   cancelación no cuenta como falla del proveedor).
 * Lanza el error del proveedor: el llamador decide si lo tolera.
 */
export function guardedSearcher(provider: FlightProvider, options: GuardOptions): FlightSearcher {
  const annotated = withAnnotations(provider);
  const timeout =
    options.timeoutMs ?? (provider.bookable ? BOOKABLE_SEARCH_TIMEOUT_MS : REFERENCE_SEARCH_TIMEOUT_MS);
  const cache = options.persistent ? cachedPersistent : cached;
  const honorCircuit = options.honorCircuit !== false;

  return {
    async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
      throwIfAborted(ctx?.signal);
      if (honorCircuit && isCircuitOpen(provider.id)) {
        recordProviderCall(provider.id, "skipped", null);
        return [];
      }
      const started = Date.now();
      try {
        // El signal que recibe el provider se aborta por timeout O por el llamador:
        // en ambos casos se corta el fetch real, no solo la espera.
        const results = await withTimeout(
          (signal) =>
            cache(`${provider.id}|${flightCacheKey(params)}`, options.ttlMs, () =>
              annotated.search(params, { ...ctx, signal }),
            ),
          timeout,
          ctx?.signal,
        );
        recordProviderCall(
          provider.id,
          results.length > 0 ? "ok" : "empty",
          Date.now() - started,
          null,
          undefined,
          // Reservable: "sin vuelos" es una respuesta válida, no un síntoma de bloqueo.
          { emptyOpensCircuit: !provider.bookable },
        );
        return results;
      } catch (err) {
        // Cancelación del llamador: no es una falla del proveedor, no alimenta el breaker.
        if (isCallerAbort(err, ctx?.signal)) throw err;
        recordProviderCall(provider.id, statusFromError(err), Date.now() - started, errorMessage(err));
        throw err;
      }
    },
  };
}
