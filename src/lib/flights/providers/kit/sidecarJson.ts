import { ApiError } from "@/lib/errors";
import { httpJson } from "./httpJson";

export interface SidecarOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * POST JSON a un sidecar local (itamx, gflights) por el transporte común.
 *
 * - Sin reintentos: son llamadas largas (ITA tarda 40-50 s) y, si el sidecar
 *   está caído, reintentar al instante no ayuda.
 * - Conserva los códigos que ya entienden los mappers y las métricas:
 *   `sidecar_unreachable` (no conecta), `rate_limit` (429), `<provider>_error`
 *   (otro status). `timeout` y `aborted` llegan tal cual.
 */
export async function sidecarJson<T>(
  provider: string,
  url: string,
  body: unknown,
  options: SidecarOptions,
): Promise<T> {
  try {
    return await httpJson<T>(url, {
      method: "POST",
      body,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      maxRetries: 0,
      provider,
      errorCode: (status) => (status === 429 ? "rate_limit" : `${provider}_error`),
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === "network_error") {
      throw new ApiError("sidecar_unreachable", `No se pudo conectar con el sidecar de ${provider}.`, undefined, {
        providerId: provider,
        retryable: true,
      });
    }
    throw err;
  }
}
