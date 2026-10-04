/**
 * Helpers COMPARTIDOS de las rutas de fecha (calendar / matrix / discovery).
 *
 * Antes, cada ruta (`/calendar`, `/matrix`, `/discovery`) reimplementaba lo mismo:
 * un `cachedSearcher` para envolver un provider como buscador cacheado, un predicado
 * `hasPrices` propio, y su propio bucle sobre `tryDateSource`. Eran copias con
 * pequeñas divergencias (P1.2 de la auditoría). Este módulo las UNIFICA en una sola
 * definición, sin cambiar la resiliencia: sigue apoyándose en `tryDateSource`
 * (breaker + métricas + timeout) del orquestador. Las rutas quedan como presets
 * finos que arman la lista de fuentes y delegan la cascada acá.
 */

import { cachedPersistent } from "@/lib/persistentCache";
import { flightCacheKey } from "./request";
import { withAnnotations } from "./annotate";
import { tryDateSource, type SourceAttempt } from "./dateSearchOrchestrator";
import type { FlightSearcher } from "./cheapest";
import type { FlightCalendarResult } from "./calendar";
import type { FlightMatrixResult } from "./matrix";
import type { DiscoveryGrid } from "./discovery";
import type { FlightProvider, FlightSearchParams, SearchContext } from "./types";

/**
 * Envuelve un provider como searcher cacheado con anotaciones centrales garantizadas.
 * Clave = `${providerId}|${búsqueda}`, para que dos providers distintos no colisionen
 * sobre la misma ruta+fecha. (Fix H3: garantiza withAnnotations en calendar/matrix/discovery).
 *
 * Fase 1: usa el cache PERSISTENTE (memoria → disco) para que las verificaciones
 * caras de Ignav sobrevivan reinicios del server y no se re-gasten. El TTL sigue
 * siendo el de la agencia; a nivel de proceso el comportamiento es idéntico.
 */
export function cachedSearcher(provider: FlightProvider, ttlMs: number): FlightSearcher {
  const annotated = withAnnotations(provider);
  return {
    search(params: FlightSearchParams, ctx?: SearchContext) {
      return cachedPersistent(`${provider.id}|${flightCacheKey(params)}`, ttlMs, () =>
        annotated.search(params, ctx),
      );
    },
  };
}

/** true si el CALENDARIO (1-D) tiene al menos un día con precio. */
export function hasPricesDays(r: FlightCalendarResult): boolean {
  return r.days.some((d) => d.price !== null);
}

/** true si la MATRIZ (ida×vuelta) tiene al menos una celda con precio. */
export function hasPricesCells(m: FlightMatrixResult): boolean {
  return m.cells.some((c) => c.price !== null);
}

/** true si la GRILLA de descubrimiento (salida×noches) tiene al menos una celda con precio. */
export function hasPricesGrid(g: DiscoveryGrid): boolean {
  return g.cells.some((c) => c.price !== null);
}

/**
 * Corre una cascada de intentos por el orquestador y devuelve el PRIMER resultado
 * con datos (no-null), o `null` si ninguna fuente respondió. Cada intento pasa por
 * `tryDateSource` (breaker + métricas + timeout backstop), así que un fallo/vacío
 * cae a la siguiente fuente dejando huella en el semáforo. NO lanza.
 */
export async function runSourceCascade<T>(attempts: SourceAttempt<T>[]): Promise<T | null> {
  for (const attempt of attempts) {
    const result = await tryDateSource(attempt);
    if (result !== null) return result;
  }
  return null;
}
