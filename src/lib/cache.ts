/**
 * Cache simple en memoria con TTL.
 *
 * Objetivo: evitar repetir requests pagos a Ignav si el vendedor vuelve a
 * buscar la misma ruta+fecha dentro de una ventana corta (15-30 min).
 *
 * - LRU con tope (`CACHE_MAX_ENTRIES`, default 2000): no crece sin límite.
 * - Dedupe en vuelo: dos pedidos idénticos simultáneos comparten UN producer
 *   (antes pagaban dos veces).
 * - Los resultados VACÍOS (lista sin elementos) se guardan con TTL corto: un
 *   "no hay vuelos" puede ser transitorio y no debe quedar fijo 20-60 min.
 *
 * Es un cache por instancia de proceso (suficiente para una herramienta interna).
 * Si en el futuro se despliega en varias instancias, migrar a Redis u similar.
 */

interface Entry<T> {
  value: T;
  expiresAt: number;
}

/** TTL máximo para un resultado vacío. */
export const EMPTY_TTL_MS = 2 * 60 * 1000;

const DEFAULT_MAX_ENTRIES = 2000;

function maxEntries(): number {
  const n = Number(process.env.CACHE_MAX_ENTRIES);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_ENTRIES;
}

// Map conserva el orden de inserción: el primero es el menos usado recientemente.
const store = new Map<string, Entry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

/** Devuelve el valor cacheado si sigue vigente, o undefined. */
export function cacheGet<T>(key: string): T | undefined {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return undefined;
  }
  // LRU: lo recién leído pasa al final.
  store.delete(key);
  store.set(key, entry);
  return entry.value as T;
}

/** Guarda un valor con un TTL en milisegundos. */
export function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  store.delete(key);
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  const max = maxEntries();
  while (store.size > max) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/** true si el valor es un resultado vacío (lista sin elementos). */
export function isEmptyResult(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

/** TTL efectivo: el pedido, o el corto si el resultado vino vacío. */
export function effectiveTtl(value: unknown, ttlMs: number): number {
  return isEmptyResult(value) ? Math.min(ttlMs, EMPTY_TTL_MS) : ttlMs;
}

/** Cancelación del llamador (no es un error del producer que valga para otros). */
function isAbort(err: unknown): boolean {
  const e = err as { name?: string; code?: string } | null;
  return e?.name === "AbortError" || e?.code === "aborted";
}

/**
 * Núcleo: devuelve el valor cacheado o lo carga con `load` (que además decide el
 * TTL), deduplicando cargas simultáneas de la misma clave. Los errores NO se
 * cachean. Si la carga compartida se canceló por OTRO llamador, éste hace la suya.
 */
export async function cachedEntry<T>(
  key: string,
  load: () => Promise<{ value: T; ttlMs: number }>,
): Promise<T> {
  const hit = cacheGet<T>(key);
  if (hit !== undefined) return hit;

  const shared = inflight.get(key) as Promise<T> | undefined;
  if (shared) {
    try {
      return await shared;
    } catch (err) {
      if (!isAbort(err)) throw err;
      // la canceló quien la inició: seguimos con una carga propia
    }
  }

  const mine = (async () => {
    const { value, ttlMs } = await load();
    cacheSet(key, value, ttlMs);
    return value;
  })();
  inflight.set(key, mine);
  try {
    return await mine;
  } finally {
    if (inflight.get(key) === mine) inflight.delete(key);
  }
}

/**
 * Devuelve el valor cacheado o lo calcula con `producer`, lo cachea y lo retorna.
 * Los errores del producer NO se cachean.
 */
export async function cached<T>(
  key: string,
  ttlMs: number,
  producer: () => Promise<T>,
): Promise<T> {
  return cachedEntry(key, async () => {
    const value = await producer();
    return { value, ttlMs: effectiveTtl(value, ttlMs) };
  });
}

/** Cantidad de entradas en memoria (para tests y diagnóstico). */
export function cacheSize(): number {
  return store.size;
}

/** Limpia todo el cache (útil en tests). */
export function cacheClear(): void {
  store.clear();
  inflight.clear();
}
