/**
 * Cache PERSISTENTE en disco con TTL (Fase 1).
 *
 * El `cache.ts` en memoria muere con el proceso: al reiniciar el dev server se
 * re-gastan las verificaciones caras de Ignav. Esta capa las persiste en `.cache/`
 * (gitignoreado, mismo patrón fs que `settings.ts`/`store.ts`), respetando el TTL de
 * la agencia. Lectura en dos niveles: memoria (rápida) → disco → producer.
 *
 * SOLO server (usa fs). Best-effort: cualquier fallo de disco cae al comportamiento
 * en memoria (nunca rompe la búsqueda). Un entry vencido en disco se borra al leerlo.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { cachedEntry, cacheClear, effectiveTtl } from "./cache";
import { dataPath } from "@/lib/dataDir";

interface DiskEntry<T> {
  key: string;
  value: T;
  expiresAt: number;
}

const DEFAULT_DIR = dataPath(".cache", "flights");

function fileFor(dir: string, key: string): string {
  const hash = crypto.createHash("sha1").update(key).digest("hex");
  return path.join(dir, `${hash}.json`);
}

/** Lee un entry vigente del disco, o undefined (vencido/roto/ausente lo tratan igual). */
function readDisk<T>(dir: string, key: string): DiskEntry<T> | undefined {
  const file = fileFor(dir, key);
  try {
    const entry = JSON.parse(fs.readFileSync(file, "utf8")) as DiskEntry<T>;
    if (typeof entry.expiresAt !== "number" || Date.now() > entry.expiresAt) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ya no está / no se pudo: da igual */
      }
      return undefined;
    }
    return entry;
  } catch {
    return undefined;
  }
}

function writeDisk<T>(dir: string, key: string, value: T, expiresAt: number): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileFor(dir, key), JSON.stringify({ key, value, expiresAt } satisfies DiskEntry<T>), "utf8");
  } catch {
    /* disco lleno / permisos: seguimos solo con memoria */
  }
}

/** Antigüedad máxima de un archivo de cache (los TTL reales son de minutos u horas). */
export const SWEEP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Borra del disco los archivos de cache viejos. Antes solo se borraban al leerlos,
 * así que una búsqueda que nunca se repetía quedaba en disco para siempre.
 * Usa la fecha de modificación (no abre los archivos). Devuelve cuántos borró.
 */
export function sweepPersistentCache(
  dir: string = DEFAULT_DIR,
  maxAgeMs: number = SWEEP_MAX_AGE_MS,
  now: number = Date.now(),
): number {
  let removed = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(dir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > maxAgeMs) {
          fs.unlinkSync(file);
          removed++;
        }
      } catch {
        /* lo borró otro / sin permisos: da igual */
      }
    }
  } catch {
    /* el directorio no existe todavía */
  }
  return removed;
}

const swept = new Set<string>();

/** Barrido único por proceso y por directorio, fuera del camino de la request. */
function maybeSweep(dir: string): void {
  if (swept.has(dir) || process.env.VITEST) return;
  swept.add(dir);
  const t = setTimeout(() => sweepPersistentCache(dir), 0);
  (t as { unref?: () => void }).unref?.();
}

/**
 * Fábrica del cache persistente sobre un `dir` (para testear en temp). Devuelve una
 * función con la MISMA firma que `cached` (drop-in): `(key, ttlMs, producer) => T`.
 */
export function createPersistentCache(dir: string = DEFAULT_DIR) {
  return async function cachedPersistent<T>(
    key: string,
    ttlMs: number,
    producer: () => Promise<T>,
  ): Promise<T> {
    maybeSweep(dir);
    // Memoria + dedupe en vuelo los resuelve `cachedEntry`; acá se agrega el disco.
    return cachedEntry<T>(key, async () => {
      // disco (rehidrata memoria con el TTL restante)
      const disk = readDisk<T>(dir, key);
      if (disk !== undefined) {
        return { value: disk.value, ttlMs: Math.max(0, disk.expiresAt - Date.now()) };
      }
      // producer (los errores NO se cachean; un vacío se guarda con TTL corto)
      const value = await producer();
      const ttl = effectiveTtl(value, ttlMs);
      writeDisk(dir, key, value, Date.now() + ttl);
      return { value, ttlMs: ttl };
    });
  };
}

/** Instancia por defecto (dir `.cache/flights/`). Drop-in de `cached`. */
export const cachedPersistent = createPersistentCache();

/** Borra el cache en disco (y limpia memoria). Útil en tests para aislar. */
export function clearPersistentCache(dir: string = DEFAULT_DIR): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* no existía / no se pudo: da igual */
  }
  cacheClear();
}
