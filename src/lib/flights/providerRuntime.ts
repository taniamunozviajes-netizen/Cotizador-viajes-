/**
 * Runtime común de una búsqueda a un proveedor: la MISMA cadena para la búsqueda
 * principal (agregador) y para las búsquedas por fecha (grilla, verificación):
 *
 *   anotación (idempotente) → cache + dedupe en vuelo → breaker + métricas →
 *   cola por proveedor → timeout que cancela → [hoja: log por llamada + request real]
 *
 * Antes cada camino tenía su mitad: el agregador hacía breaker/métricas/timeout y
 * el buscador por fecha solo cache. Las verificaciones de la grilla no figuraban
 * en el semáforo ni tenían timeout propio.
 */

import { cached } from "@/lib/cache";
import { createPool, type Pool } from "@/lib/concurrency";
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

/**
 * Requests simultáneos por proveedor (`PROVIDER_MAX_CONCURRENCY`, default 8).
 *
 * Medido contra Ignav (2026-10-04): responde ~1 búsqueda/s sin importar cuántas se
 * le manden juntas. 8 en paralelo tardan ~7 s cada una; 20, ~18 s; las 40 de una
 * grilla, más de 28 s → TODAS vencían el timeout y la grilla salía vacía. Con cola,
 * el total es el mismo pero cada búsqueda vuelve rápido y ninguna vence.
 */
function maxConcurrency(): number {
  const n = Number(process.env.PROVIDER_MAX_CONCURRENCY);
  return Number.isInteger(n) && n > 0 ? n : 8;
}

// En globalThis: el mismo pool para todas las rutas (cada route es un bundle aparte).
const poolStore = globalThis as unknown as { __flightProviderPools?: Map<string, Pool> };
const pools: Map<string, Pool> = poolStore.__flightProviderPools ?? (poolStore.__flightProviderPools = new Map());

/** Cola de requests de un proveedor (compartida por búsqueda, grilla, matriz y verificación). */
export function providerPool(providerId: string): Pool {
  let pool = pools.get(providerId);
  if (!pool) {
    pool = createPool(maxConcurrency());
    pools.set(providerId, pool);
  }
  return pool;
}

/** Para tests: descarta las colas (y sus tareas pendientes). */
export function resetProviderPools(): void {
  for (const p of pools.values()) p.clear();
  pools.clear();
}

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
        // El timeout corre desde que la búsqueda SALE de la cola, no desde que entra:
        // esperar turno no es que el proveedor esté lento. Un hit de cache no hace cola.
        const results = await cache(`${provider.id}|${flightCacheKey(params)}`, options.ttlMs, () =>
          providerPool(provider.id)(
            () => withTimeout((signal) => annotated.search(params, { ...ctx, signal }), timeout, ctx?.signal),
            { signal: ctx?.signal },
          ),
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
