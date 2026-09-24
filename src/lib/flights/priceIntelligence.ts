/**
 * PriceIntelligencePort (Fase F7) — el puerto para contextualizar un precio.
 *
 * Responde "¿USD 1.200 está alto o bajo para esta ruta?" con números, no con
 * opiniones. La pregunta es legítima y vieja; lo nuevo es de dónde sale el dato.
 *
 * Por qué un PUERTO y no una función: la primera implementación mira NUESTRO
 * histórico (`own-history`), que es dato real de las rutas que efectivamente
 * cotizamos. Si algún día entra un tercero que predice precios, entra por acá sin
 * tocar a los consumidores. Y —esto es lo que importa— cada respuesta viene
 * marcada con su `kind`: un dato medido y una inferencia de un tercero NO son lo
 * mismo, y el vendedor tiene que poder distinguirlos de un vistazo.
 *
 * La regla que evita que esto se vuelva humo: `sampleSize` SIEMPRE visible, y con
 * muestra insuficiente el puerto dice `source: "none"` en vez de inventar un
 * percentil sobre tres puntos. Sin datos se dice "no hay datos", no se estima.
 */

import type { PriceObservation } from "./priceHistory";

/** Qué ruta y qué precio se está preguntando. */
export interface PriceContextQuery {
  origin: string;
  destination: string;
  /** El precio a contextualizar, en USD. */
  priceUsd: number;
  /** Fecha de salida (YYYY-MM-DD). Acota la ventana si la implementación puede. */
  departureDate?: string;
  /** Solo observaciones de los últimos N días. Default 90. */
  lookbackDays?: number;
  /** Mínimo de observaciones para afirmar algo. Default 8. */
  minPoints?: number;
  /** Reloj inyectable (tests). */
  now?: () => number;
}

/**
 * De dónde salió el contexto y de qué NATURALEZA es.
 *
 * `dato` = lo medimos nosotros. `inferencia` = alguien lo predice. La distinción
 * viaja hasta la UI a propósito: presentar una predicción como medición es
 * exactamente el tipo de error que hace que un vendedor pierda credibilidad.
 */
export type ContextKind = "dato" | "inferencia";

export interface PriceContext {
  /** "own-history" | "airhint" | "none". */
  source: string;
  kind: ContextKind;
  /**
   * Cuántas observaciones respaldan esto. SIEMPRE se muestra: es lo que permite
   * juzgar si el percentil significa algo.
   */
  sampleSize: number;
  /** Percentil del precio consultado dentro de la muestra [0..1]. null sin muestra. */
  percentile: number | null;
  medianUsd: number | null;
  minUsd: number | null;
  maxUsd: number | null;
  /**
   * Hacia dónde se movió el precio en la ventana. "flat" cuando el movimiento es
   * menor al umbral: decir "subió" por un 1% sería ruido vendido como señal.
   */
  trend: "up" | "down" | "flat" | "unknown";
  /** Ventana efectivamente mirada, en días. */
  lookbackDays: number;
  /**
   * Por qué no hay contexto, cuando no lo hay. Para que la UI diga algo útil en
   * vez de mostrar un vacío.
   */
  reason?: "no-data" | "sample-too-small";
}

/**
 * El puerto. `context` es SÍNCRONO a propósito: la implementación propia lee de
 * disco y no necesita await. Una implementación remota (un tercero por HTTP) usa
 * `PriceIntelligenceAsyncPort` y el consumidor la envuelve — así el caso común no
 * paga el costo de manejar una promesa que nunca lo es.
 */
export interface PriceIntelligencePort {
  /** Id estable de la implementación (viaja en `source`). */
  readonly id: string;
  readonly kind: ContextKind;
  context(q: PriceContextQuery): PriceContext;
}

/** Variante para implementaciones que sí van por red (ej. un tercero). */
export interface PriceIntelligenceAsyncPort {
  readonly id: string;
  readonly kind: ContextKind;
  context(q: PriceContextQuery): Promise<PriceContext>;
}

/** El contexto vacío: sin datos NO se estima nada. */
export function emptyContext(
  reason: "no-data" | "sample-too-small",
  sampleSize = 0,
  lookbackDays = 90,
): PriceContext {
  return {
    source: "none",
    kind: "dato",
    sampleSize,
    percentile: null,
    medianUsd: null,
    minUsd: null,
    maxUsd: null,
    trend: "unknown",
    lookbackDays,
    reason,
  };
}

/**
 * Los números que la IA PUEDE mencionar al hablar de un contexto de precio.
 * Mismo criterio que `allowedNumbers` del factsheet: lo que no está acá, se
 * considera inventado y tumba la respuesta al fallback determinista.
 */
export function allowedContextNumbers(c: PriceContext): Set<number> {
  const allow = new Set<number>();
  allow.add(c.sampleSize);
  allow.add(c.lookbackDays);
  if (c.percentile !== null) allow.add(Math.round(c.percentile * 100));
  if (c.medianUsd !== null) allow.add(Math.round(c.medianUsd));
  if (c.minUsd !== null) allow.add(Math.round(c.minUsd));
  if (c.maxUsd !== null) allow.add(Math.round(c.maxUsd));
  // Conteos chicos (ordinales, "los 3 últimos", etc.).
  for (let i = 0; i <= 10; i++) allow.add(i);
  return allow;
}

/** Filtra observaciones por ventana temporal. PURO. */
export function withinLookback(
  observations: readonly PriceObservation[],
  lookbackDays: number,
  nowMs: number,
): PriceObservation[] {
  const cutoff = nowMs - lookbackDays * 86_400_000;
  return observations.filter((o) => {
    const t = Date.parse(o.observedAt);
    return Number.isFinite(t) && t >= cutoff;
  });
}
