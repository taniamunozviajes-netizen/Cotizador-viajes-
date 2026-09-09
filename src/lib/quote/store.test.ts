import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFsQuoteStore, type QuoteStore } from "./store";
import { initialQuoteSession, type QuoteSession } from "./session";

let dir: string;
let store: QuoteStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "quotes-test-"));
  store = createFsQuoteStore(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function sessionWith(markup = 25): QuoteSession {
  const s = initialQuoteSession(markup);
  s.intent = { route: { origins: ["EZE"], destinations: ["MAD"] }, dateWindow: { start: "2026-11-01", windowDays: 30 } };
  return s;
}

describe("fsQuoteStore", () => {
  it("guarda y recupera una cotización con id derivado", async () => {
    const saved = await store.save({ session: sessionWith(), label: "Madrid noviembre" });
    expect(saved.id).toMatch(/^\d{14}-madrid-noviembre$/);
    expect(saved.createdAt).toBe(saved.updatedAt);

    const got = await store.get(saved.id);
    expect(got?.label).toBe("Madrid noviembre");
    expect(got?.session.intent.route?.destinations).toEqual(["MAD"]);
  });

  it("actualiza en el lugar preservando createdAt cuando se pasa el id", async () => {
    const first = await store.save({ session: sessionWith(), label: "v1" });
    await new Promise((r) => setTimeout(r, 5));
    const second = await store.save({ id: first.id, session: sessionWith(30), label: "v2" });
    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt >= first.updatedAt).toBe(true);
    expect(second.label).toBe("v2");

    const list = await store.list();
    expect(list).toHaveLength(1); // no duplica
  });

  it("lista resúmenes, más recientes primero", async () => {
    await store.save({ session: sessionWith(), label: "uno" });
    await new Promise((r) => setTimeout(r, 5));
    await store.save({ session: sessionWith(), label: "dos" });
    const list = await store.list();
    expect(list.map((q) => q.label)).toEqual(["dos", "uno"]);
    expect(list[0]).toHaveProperty("destination");
    expect(list[0]).toHaveProperty("totalUsd");
  });

  it("borra y devuelve false si no existe", async () => {
    const saved = await store.save({ session: sessionWith() });
    expect(await store.delete(saved.id)).toBe(true);
    expect(await store.get(saved.id)).toBeNull();
    expect(await store.delete(saved.id)).toBe(false);
  });

  it("rechaza ids inseguros (path traversal)", async () => {
    expect(await store.get("../../etc/passwd")).toBeNull();
    expect(await store.delete("../secreto")).toBe(false);
  });

  it("lista vacío cuando el directorio no existe todavía", async () => {
    const fresh = createFsQuoteStore(path.join(dir, "no-existe-aun"));
    expect(await fresh.list()).toEqual([]);
  });

  it("deriva una etiqueta por defecto si no se pasa una", async () => {
    const saved = await store.save({ session: sessionWith() });
    expect(saved.label.length).toBeGreaterThan(0);
  });
});
