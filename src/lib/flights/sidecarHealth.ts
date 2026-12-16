/**
 * Salud de los sidecars locales (ITA Matrix, Google Flights).
 *
 * Son procesos aparte que NO arrancan con la app: si están apagados, las fuentes
 * de referencia no responden. Se consulta su `/health` para poder avisarlo ANTES
 * de buscar, en vez de enterarse por una grilla sin referencia.
 */

import { gflightsConfig, itamxConfig, olaConfig } from "@/lib/config";

export type SidecarState = "up" | "down";

/** Proveedores que dependen de un sidecar local, con su URL base (null = modo mock). */
function sidecarBaseUrl(providerId: string): string | null {
  if (providerId === "itamx") {
    const cfg = itamxConfig();
    return cfg.useMock ? null : cfg.baseUrl;
  }
  if (providerId === "gflights") {
    const cfg = gflightsConfig();
    return cfg.useMock ? null : cfg.baseUrl;
  }
  if (providerId === "ola") {
    const cfg = olaConfig();
    return cfg.useMock ? null : cfg.baseUrl;
  }
  return null;
}

/**
 * Estado del sidecar de un proveedor, o null si no usa sidecar (o está en mock).
 * Nunca lanza; un `/health` que no contesta en `timeoutMs` cuenta como apagado.
 */
export async function sidecarState(providerId: string, timeoutMs = 1500): Promise<SidecarState | null> {
  const base = sidecarBaseUrl(providerId);
  if (!base) return null;
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    return res.ok ? "up" : "down";
  } catch {
    return "down";
  }
}
