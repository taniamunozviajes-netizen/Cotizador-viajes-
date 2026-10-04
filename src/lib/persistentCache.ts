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
import { cacheGet, cacheSet, cacheClear } from "./cache";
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
    // 1) memoria
    const mem = cacheGet<T>(key);
    if (mem !== undefined) return mem;
    // 2) disco (rehidrata memoria con el TTL restante)
    const disk = readDisk<T>(dir, key);
    if (disk !== undefined) {
      cacheSet(key, disk.value, Math.max(0, disk.expiresAt - Date.now()));
      return disk.value;
    }
    // 3) producer (los errores NO se cachean)
    const value = await producer();
    const expiresAt = Date.now() + ttlMs;
    cacheSet(key, value, ttlMs);
    writeDisk(dir, key, value, expiresAt);
    return value;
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
