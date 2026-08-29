/**
 * Cache simple en memoria con TTL.
 *
 * Objetivo: evitar repetir requests pagos a Ignav si el vendedor vuelve a
 * buscar la misma ruta+fecha dentro de una ventana corta (15-30 min).
 *
 * Es un cache por instancia de proceso (suficiente para una herramienta interna).
 * Si en el futuro se despliega en varias instancias, migrar a Redis u similar.
 */

interface Entry<T> {
  value: T;
  expiresAt: number;
}

const store = new Map<string, Entry<unknown>>();

/** Devuelve el valor cacheado si sigue vigente, o undefined. */
export function cacheGet<T>(key: string): T | undefined {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return undefined;
  }
  return entry.value as T;
}

/** Guarda un valor con un TTL en milisegundos. */
export function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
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
  const hit = cacheGet<T>(key);
  if (hit !== undefined) return hit;
  const value = await producer();
  cacheSet(key, value, ttlMs);
  return value;
}

/** Limpia todo el cache (útil en tests). */
export function cacheClear(): void {
  store.clear();
}
