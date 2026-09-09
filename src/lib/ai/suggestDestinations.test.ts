import { describe, it, expect } from "vitest";
import { suggestDestinations, fallbackDestinations } from "./suggestDestinations";

describe("fallbackDestinations", () => {
  it("une grupos que matchean el brief", () => {
    const r = fallbackDestinations("algo en Europa con playa");
    expect(r).toContain("MAD"); // europa
    expect(r).toContain("PUJ"); // playa
    expect(r.length).toBeLessThanOrEqual(6);
  });
  it("sin match usa un set popular", () => {
    expect(fallbackDestinations("no sé, sorprendeme").length).toBeGreaterThan(0);
  });
  it("no duplica IATAs entre grupos", () => {
    const r = fallbackDestinations("Europa, España, Italia");
    expect(new Set(r).size).toBe(r.length);
  });
});

describe("suggestDestinations", () => {
  it("sin callLLM cae al fallback determinista", async () => {
    const r = await suggestDestinations("Europa barata");
    expect(r.source).toBe("fallback");
    expect(r.iatas).toContain("MAD");
  });

  it("usa el LLM cuando devuelve IATAs válidos", async () => {
    const llm = async () => JSON.stringify({ destinations: ["mad", "BCN", "fco"] });
    const r = await suggestDestinations("Europa", llm);
    expect(r.source).toBe("ai");
    expect(r.iatas).toEqual(["MAD", "BCN", "FCO"]); // normaliza a mayúscula, dedupe
  });

  it("cae al fallback si el LLM devuelve basura", async () => {
    const llm = async () => "no es json";
    const r = await suggestDestinations("playa", llm);
    expect(r.source).toBe("fallback");
    expect(r.iatas).toContain("PUJ");
  });

  it("respeta el tope max", async () => {
    const r = await suggestDestinations("Europa playa Brasil Sudamerica EEUU", undefined, 4);
    expect(r.iatas.length).toBe(4);
  });
});
