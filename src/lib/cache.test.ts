import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cached, cacheClear, cacheGet, cacheSet, cacheSize, effectiveTtl, EMPTY_TTL_MS } from "./cache";
import { createPersistentCache, sweepPersistentCache } from "./persistentCache";

beforeEach(() => cacheClear());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("cached — dedupe en vuelo", () => {
  it("dos llamadas simultáneas con la misma clave = un solo producer", async () => {
    const d = deferred<number[]>();
    const producer = vi.fn(() => d.promise);
    const a = cached("k", 60_000, producer);
    const b = cached("k", 60_000, producer);
    d.resolve([1, 2]);
    expect(await a).toEqual([1, 2]);
    expect(await b).toEqual([1, 2]);
    expect(producer).toHaveBeenCalledTimes(1);
  });

  it("claves distintas no se comparten", async () => {
    const producer = vi.fn(async () => [1]);
    await Promise.all([cached("a", 1000, producer), cached("b", 1000, producer)]);
    expect(producer).toHaveBeenCalledTimes(2);
  });

  it("un error del producer llega a todos y NO se cachea", async () => {
    const producer = vi.fn(async () => {
      throw new Error("boom");
    });
    const [a, b] = await Promise.allSettled([cached("k", 1000, producer), cached("k", 1000, producer)]);
    expect(a.status).toBe("rejected");
    expect(b.status).toBe("rejected");
    expect(producer).toHaveBeenCalledTimes(1);
    const again = vi.fn(async () => [9]);
    expect(await cached("k", 1000, again)).toEqual([9]);
  });

  it("si quien inició la carga la cancela, el otro pedido hace la suya y no pierde su resultado", async () => {
    const first = deferred<number[]>();
    const a = cached("k", 1000, () => first.promise);
    const second = vi.fn(async () => [7]);
    const b = cached("k", 1000, second);
    first.reject(Object.assign(new Error("Cancelado por el llamador"), { code: "aborted" }));
    await expect(a).rejects.toMatchObject({ code: "aborted" });
    expect(await b).toEqual([7]);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("cached — vacíos con TTL corto", () => {
  it("effectiveTtl acorta solo las listas vacías", () => {
    expect(effectiveTtl([], 3_600_000)).toBe(EMPTY_TTL_MS);
    expect(effectiveTtl([], 30_000)).toBe(30_000);
    expect(effectiveTtl([1], 3_600_000)).toBe(3_600_000);
    expect(effectiveTtl({ cells: [] }, 3_600_000)).toBe(3_600_000);
  });

  it("un resultado vacío vence a los 2 minutos; uno con datos respeta su TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T12:00:00Z"));
    const empty = vi.fn(async () => [] as number[]);
    const full = vi.fn(async () => [1]);
    await cached("vacio", 60 * 60_000, empty);
    await cached("lleno", 60 * 60_000, full);

    vi.setSystemTime(new Date("2026-10-04T12:01:00Z"));
    await cached("vacio", 60 * 60_000, empty);
    expect(empty).toHaveBeenCalledTimes(1); // todavía vigente

    vi.setSystemTime(new Date("2026-10-04T12:03:00Z"));
    await cached("vacio", 60 * 60_000, empty);
    await cached("lleno", 60 * 60_000, full);
    expect(empty).toHaveBeenCalledTimes(2); // venció
    expect(full).toHaveBeenCalledTimes(1);
  });
});

describe("cache en memoria — LRU con tope", () => {
  it("no supera CACHE_MAX_ENTRIES y descarta el menos usado recientemente", () => {
    vi.stubEnv("CACHE_MAX_ENTRIES", "3");
    cacheSet("a", 1, 1000);
    cacheSet("b", 2, 1000);
    cacheSet("c", 3, 1000);
    expect(cacheGet("a")).toBe(1); // "a" pasa a ser el más reciente
    cacheSet("d", 4, 1000);
    expect(cacheSize()).toBe(3);
    expect(cacheGet("b")).toBeUndefined(); // el menos usado se fue
    expect(cacheGet("a")).toBe(1);
    expect(cacheGet("d")).toBe(4);
  });
});

describe("cache persistente", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcache-f2-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("dedupe en vuelo también con disco", async () => {
    const cache = createPersistentCache(dir);
    const d = deferred<number[]>();
    const producer = vi.fn(() => d.promise);
    const a = cache("k", 60_000, producer);
    const b = cache("k", 60_000, producer);
    d.resolve([5]);
    expect(await a).toEqual([5]);
    expect(await b).toEqual([5]);
    expect(producer).toHaveBeenCalledTimes(1);
  });

  it("un vacío se guarda en disco con el TTL corto", async () => {
    const cache = createPersistentCache(dir);
    const before = Date.now();
    await cache("k", 60 * 60_000, async () => []);
    const [file] = fs.readdirSync(dir);
    const entry = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    expect(entry.expiresAt - before).toBeLessThanOrEqual(EMPTY_TTL_MS + 1000);
  });

  it("sweepPersistentCache borra los archivos viejos y deja los recientes", () => {
    const old = path.join(dir, "viejo.json");
    const fresh = path.join(dir, "nuevo.json");
    const other = path.join(dir, "nota.txt");
    for (const f of [old, fresh, other]) fs.writeFileSync(f, "{}");
    const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
    fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
    fs.utimesSync(other, twoDaysAgo, twoDaysAgo);

    expect(sweepPersistentCache(dir)).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(["nota.txt", "nuevo.json"]);
    expect(sweepPersistentCache(path.join(dir, "no-existe"))).toBe(0);
  });
});
