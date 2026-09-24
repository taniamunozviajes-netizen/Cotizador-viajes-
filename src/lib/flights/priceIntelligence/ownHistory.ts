/**
 * own-history (Fase F7) — la primera implementación del puerto.
 *
 * Mira NUESTRAS observaciones: cada resultado que el motor trajo alguna vez quedó
 * grabado con su precio, su procedencia y su fecha (F1). Eso convierte al sistema
 * en su propia fuente de historia, sobre las rutas que realmente cotizamos.
 *
 * Es `kind: "dato"`: se midió, no se predijo. La diferencia importa y viaja a la UI.
 *
 * Tres decisiones que lo mantienen honesto:
 *
 *   1. `minPoints` (default 8): con menos observaciones un percentil es ruido con
 *      pinta de estadística. Por debajo del umbral devuelve `source: "none"` con
 *      `reason: "sample-too-small"` — y el sampleSize igual, para que se vea CUÁNTO
 *      falta.
 *   2. Solo cuenta lo CONFIRMADO y vendible. Un precio estimado de calendario no
 *      es una observación de mercado: mezclarlo correría la mediana hacia abajo y
 *      haría parecer caro lo que no lo es.
 *   3. La tendencia compara la mitad vieja contra la nueva, y llama "flat" a todo
 *      movimiento menor al 5%. Decir "subió" por un 1% es vender ruido como señal.
 */

import { quantileSorted } from "@/lib/scoring/opportunity";
import { priceHistoryStore, type PriceObservation } from "../priceHistory";
import {
  emptyContext,
  withinLookback,
  type PriceContext,
  type PriceContextQuery,
  type PriceIntelligencePort,
} from "../priceIntelligence";

/** Observaciones mínimas para que un percentil signifique algo. */
export const DEFAULT_MIN_POINTS = 8;

/** Ventana por defecto: 90 días. Más atrás, el mercado ya es otro. */
export const DEFAULT_LOOKBACK_DAYS = 90;

/** Movimiento por debajo de esto es "flat": ruido, no tendencia. */
const TREND_THRESHOLD = 0.05;

/**
 * Solo observaciones que representan un precio REAL de mercado: vendible y
 * confirmado. Un estimado de calendario no es una medición.
 */
export function usableObservations(
  observations: readonly PriceObservation[],
): PriceObservation[] {
  return observations.filter(
    (o) => o.kind === "sellable" && o.confidence === "confirmed" && o.priceUsd > 0,
  );
}

/**
 * Tendencia comparando la mitad más vieja contra la más nueva (por `observedAt`).
 * Menos de 4 puntos no alcanza para partir en dos mitades con sentido.
 */
export function trendOf(observations: readonly PriceObservation[]): PriceContext["trend"] {
  if (observations.length < 4) return "unknown";
  const sorted = [...observations].sort(
    (a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt),
  );
  const mid = Math.floor(sorted.length / 2);
  const avg = (xs: readonly PriceObservation[]) =>
    xs.reduce((s, o) => s + o.priceUsd, 0) / xs.length;
  const older = avg(sorted.slice(0, mid));
  const newer = avg(sorted.slice(mid));
  if (!(older > 0)) return "unknown";
  const change = (newer - older) / older;
  if (Math.abs(change) < TREND_THRESHOLD) return "flat";
  return change > 0 ? "up" : "down";
}

/**
 * Arma el contexto a partir de observaciones ya filtradas por ruta. PURO: no toca
 * disco ni reloj (el llamador inyecta ambos), así los tests son reproducibles.
 */
export function contextFromObservations(
  observations: readonly PriceObservation[],
  q: PriceContextQuery,
  nowMs: number,
): PriceContext {
  const lookbackDays = q.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const minPoints = q.minPoints ?? DEFAULT_MIN_POINTS;

  const inWindow = withinLookback(usableObservations(observations), lookbackDays, nowMs);
  if (inWindow.length === 0) return emptyContext("no-data", 0, lookbackDays);
  // Muestra chica: se dice cuántos hay, NO se estima un percentil sobre ellos.
  if (inWindow.length < minPoints) {
    return emptyContext("sample-too-small", inWindow.length, lookbackDays);
  }

  const prices = inWindow.map((o) => o.priceUsd).sort((a, b) => a - b);
  // Percentil del precio consultado: qué fracción de la muestra está por debajo.
  const below = prices.filter((p) => p <= q.priceUsd).length;

  return {
    source: "own-history",
    kind: "dato",
    sampleSize: inWindow.length,
    percentile: below / prices.length,
    medianUsd: Math.round(quantileSorted(prices, 0.5) * 100) / 100,
    minUsd: prices[0],
    maxUsd: prices[prices.length - 1],
    trend: trendOf(inWindow),
    lookbackDays,
  };
}

/**
 * El puerto sobre el histórico propio. `readObservations` entra inyectado para que
 * los tests no dependan del disco.
 */
export function createOwnHistoryPort(
  readObservations: (route: { origin: string; destination: string }) => PriceObservation[] = (
    route,
  ) => priceHistoryStore.read(route),
): PriceIntelligencePort {
  return {
    id: "own-history",
    kind: "dato",
    context(q: PriceContextQuery): PriceContext {
      const nowMs = q.now ? q.now() : Date.now();
      const observations = readObservations({
        origin: q.origin,
        destination: q.destination,
      });
      return contextFromObservations(observations, q, nowMs);
    },
  };
}

/** El puerto por defecto: nuestro histórico. */
export const ownHistoryPort = createOwnHistoryPort();
