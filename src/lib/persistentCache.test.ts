import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPersistentCache } from "./persistentCache";
import { cacheClear } from "./cache";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcache-test-"));
  cacheClear(); // aísla del cache en memoria del proceso
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("createPersistentCache", () => {
  it("computa una vez y sirve de memoria en la segunda llamada", async () => {
    const cache = createPersistentCache(dir);
    let calls = 0;
    const producer = async () => {
      calls++;
      return { v: 42 };
    };
    const a = await cache("k1", 60_000, producer);
    const b = await cache("k1", 60_000, producer);
    expect(a).toEqual({ v: 42 });
    expect(b).toEqual({ v: 42 });
    expect(calls).toBe(1);
  });

  it("sobrevive al reinicio del proceso (lee del disco con memoria vacía)", async () => {
    const cache = createPersistentCache(dir);
    let calls = 0;
    await cache("k2", 60_000, async () => {
      calls++;
      return "hola";
    });
    // Simula reinicio: se pierde la memoria pero el disco sigue.
    cacheClear();
    const again = await cache("k2", 60_000, async () => {
      calls++;
      return "otra";
    });
    expect(again).toBe("hola"); // vino del disco, no recomputó
    expect(calls).toBe(1);
  });

  it("recomputa cuando el entry de disco venció", async () => {
    const cache = createPersistentCache(dir);
    let calls = 0;
    await cache("k3", 1, async () => {
      calls++;
      return "viejo";
    });
    cacheClear();
    await new Promise((r) => setTimeout(r, 5)); // deja vencer el TTL de 1ms
    const fresh = await cache("k3", 60_000, async () => {
      calls++;
      return "nuevo";
    });
    expect(fresh).toBe("nuevo");
    expect(calls).toBe(2);
  });

  it("escribe un archivo en el directorio del cache", async () => {
    const cache = createPersistentCache(dir);
    await cache("k4", 60_000, async () => 1);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(1);
  });
});
