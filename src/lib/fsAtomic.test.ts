import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFileAtomic, type AtomicFsOps } from "./fsAtomic";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "fs-atomic-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
  it("crea el archivo y no deja temporales", () => {
    const file = path.join(dir, "a.json");
    writeFileAtomic(file, '{"v":1}');
    expect(fs.readFileSync(file, "utf8")).toBe('{"v":1}');
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });

  it("reemplaza un archivo existente", () => {
    const file = path.join(dir, "a.json");
    writeFileAtomic(file, '{"v":1}');
    writeFileAtomic(file, '{"v":2}');
    expect(fs.readFileSync(file, "utf8")).toBe('{"v":2}');
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });

  it("si la escritura falla, el archivo anterior queda intacto y no quedan .tmp", () => {
    const file = path.join(dir, "a.json");
    writeFileAtomic(file, '{"v":1}');
    const ops: AtomicFsOps = {
      // Simula un corte a mitad de escritura: deja el temporal truncado y falla.
      writeFileSync: ((p: string) => {
        fs.writeFileSync(p, '{"v":', "utf8");
        throw new Error("disco lleno");
      }) as typeof fs.writeFileSync,
      renameSync: fs.renameSync,
      rmSync: fs.rmSync,
    };
    expect(() => writeFileAtomic(file, '{"v":2}', ops)).toThrow("disco lleno");
    expect(fs.readFileSync(file, "utf8")).toBe('{"v":1}');
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });

  it("reintenta el rename ante un bloqueo transitorio (EPERM/EBUSY)", () => {
    const file = path.join(dir, "a.json");
    let calls = 0;
    const ops: AtomicFsOps = {
      writeFileSync: fs.writeFileSync,
      renameSync: ((from: string, to: string) => {
        calls++;
        if (calls < 3) throw Object.assign(new Error("locked"), { code: "EBUSY" });
        fs.renameSync(from, to);
      }) as typeof fs.renameSync,
      rmSync: fs.rmSync,
    };
    writeFileAtomic(file, "ok", ops);
    expect(calls).toBe(3);
    expect(fs.readFileSync(file, "utf8")).toBe("ok");
  });

  it("un error no transitorio del rename no se reintenta y limpia el temporal", () => {
    const file = path.join(dir, "a.json");
    let calls = 0;
    const ops: AtomicFsOps = {
      writeFileSync: fs.writeFileSync,
      renameSync: (() => {
        calls++;
        throw Object.assign(new Error("no existe"), { code: "ENOENT" });
      }) as typeof fs.renameSync,
      rmSync: fs.rmSync,
    };
    expect(() => writeFileAtomic(file, "x", ops)).toThrow("no existe");
    expect(calls).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
