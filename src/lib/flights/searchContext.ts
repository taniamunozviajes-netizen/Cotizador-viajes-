/**
 * Contexto de una llamada a un proveedor (cancelación + correlación) y sus
 * helpers. `ctx` es opcional en todo el contrato: sin él, nada cambia.
 *
 * - `signal`: se aborta cuando el cliente cancela la operación o cierra la
 *   pestaña. Los providers lo pasan a su fetch para cortar el trabajo real.
 * - `requestId`: viaja a la línea de log de cada llamada.
 */

import { ApiError } from "@/lib/errors";
import { log as rootLog, type Logger } from "@/lib/log";
import { countRealCall } from "./metrics";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

/** Error de cancelación por el llamador (no es una falla del proveedor). */
export function abortedError(): ApiError {
  return new ApiError("aborted", "Cancelado por el llamador");
}

/** Lanza si el signal ya está abortado. Para cortar antes de empezar una etapa. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortedError();
}

/** true si el error es una cancelación del llamador (y no un timeout o una falla). */
export function isCallerAbort(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof ApiError && err.code === "aborted";
}

/**
 * Encadena el signal del llamador al AbortController propio de un provider (el
 * de su timeout). Devuelve la función de limpieza para el `finally`.
 */
export function linkAbort(controller: AbortController, signal?: AbortSignal): () => void {
  if (!signal) return () => {};
  if (signal.aborted) {
    controller.abort(signal.reason);
    return () => {};
  }
  const onAbort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

/**
 * Resuelve con `p`, o rechaza apenas se aborta el signal. No cancela el trabajo
 * de `p` (eso lo hace quien recibe el signal): solo deja de esperarlo.
 */
export function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(abortedError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export type ProviderCallStatus = "ok" | "empty" | "aborted" | "timeout" | "rate_limited" | "error";

function statusOf(err: unknown, signal?: AbortSignal): ProviderCallStatus {
  if (isCallerAbort(err, signal)) return "aborted";
  if (err instanceof ApiError) {
    if (err.code === "timeout") return "timeout";
    if (err.code === "rate_limit" || err.code === "too_many_requests") return "rate_limited";
  }
  return (err as { name?: string })?.name === "AbortError" ? "timeout" : "error";
}

/**
 * Decora un proveedor para que cada `search` REAL deje una línea `provider.call`
 * (requestId, provider, op, status, ms, count). Se aplica una sola vez, sobre la
 * hoja del registro: los hits de cache no llegan acá y no se loguean.
 */
export function withCallLog(provider: FlightProvider, logger: Logger = rootLog): FlightProvider {
  return {
    ...provider,
    async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
      const started = Date.now();
      const base = {
        requestId: ctx?.requestId ?? params.requestId,
        provider: provider.id,
        op: "search",
        route: `${params.origin}-${params.destination}`,
        date: params.departureDate,
        returnDate: params.returnDate,
      };
      countRealCall(provider.id);
      try {
        const results = await provider.search(params, ctx);
        logger.info("provider.call", {
          ...base,
          status: results.length > 0 ? "ok" : "empty",
          ms: Date.now() - started,
          count: results.length,
        });
        return results;
      } catch (err) {
        const status = statusOf(err, ctx?.signal);
        const fields = { ...base, status, ms: Date.now() - started };
        if (status === "aborted") logger.info("provider.call", fields);
        else logger.warn("provider.call", { ...fields, error: err });
        throw err;
      }
    },
  };
}
