/**
 * Envelope uniforme de respuesta (Fase F0.2 — read model para IA).
 *
 * Cada ruta de vuelos devuelve su payload propio (lista de resultados, grilla,
 * calendario, matriz). El ENVELOPE agrega, de forma CONSISTENTE entre rutas, la
 * metadata que la capa de IA (F1/F2) y el panel necesitan para razonar:
 *   - la "forma" de la búsqueda (search | calendar | matrix | discovery),
 *   - la moneda BASE del sistema (siempre USD),
 *   - cuándo se armó la respuesta (frescura),
 *   - el estado por proveedor (semáforo/salud), tomado de las métricas en vivo.
 *
 * Se adjunta de forma ADITIVA bajo la clave `envelope` para no romper a los
 * consumidores actuales de la UI (que leen el payload crudo). Los tools de IA
 * leen `response.envelope` + el payload. NUNCA lo genera la IA.
 */

import { providerMetrics, type ProviderMetricView } from "./metrics";

/** Forma de la búsqueda que produjo la respuesta. */
export type SearchShape = "search" | "calendar" | "matrix" | "discovery";

/** Metadata uniforme que acompaña a cualquier respuesta de búsqueda de vuelos. */
export interface SearchEnvelope {
  /** Qué forma de búsqueda produjo esto. */
  shape: SearchShape;
  /** Moneda base del sistema para comparar/scorear/rankear. Siempre "USD". */
  baseCurrency: "USD";
  /** Momento en que se armó la respuesta (ISO). Frescura para la IA. */
  fetchedAt: string;
  /** Estado por proveedor (semáforo, latencia, circuito) al momento de responder. */
  perProviderStatus: ProviderMetricView[];
}

/**
 * Construye la metadata del envelope para una respuesta. `providerIds` son los
 * proveedores involucrados (para el snapshot de estado). PURA respecto de la red.
 */
export function buildEnvelope(
  shape: SearchShape,
  providerIds: string[],
  now: number = Date.now(),
): SearchEnvelope {
  // Sin duplicados, preservando orden.
  const ids = [...new Set(providerIds.filter(Boolean))];
  return {
    shape,
    baseCurrency: "USD",
    fetchedAt: new Date(now).toISOString(),
    perProviderStatus: providerMetrics(ids, now),
  };
}
