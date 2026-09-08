import { describe, expect, it } from "vitest";
import {
  buildGridFactSheet,
  templateGridExplanation,
  allowedGridNumbers,
  explainGrid,
  type GridOption,
} from "./explainGrid";

const opts: GridOption[] = [
  { departureDate: "2026-10-12", returnDate: "2026-10-19", nights: 7, priceUsd: 1556, stops: 0, durationMinutes: 1135, confidence: "confirmed" },
  { departureDate: "2026-10-13", returnDate: "2026-10-24", nights: 11, priceUsd: 1796, stops: 0, durationMinutes: 1005, confidence: "confirmed" },
];

describe("buildGridFactSheet", () => {
  it("ordena por precio y calcula deltas vs la más barata", () => {
    const fs = buildGridFactSheet("MAD", opts);
    expect(fs.cheapest?.departureDate).toBe("2026-10-12");
    expect(fs.picks[0].deltaVsCheapestUsd).toBe(0);
    expect(fs.picks[1].deltaVsCheapestUsd).toBe(1796 - 1556);
  });
});

describe("templateGridExplanation", () => {
  it("recomienda la combinación más barata con fecha y noches", () => {
    const txt = templateGridExplanation(buildGridFactSheet("MAD", opts));
    expect(txt).toContain("MAD");
    expect(txt).toContain("2026-10-12");
    expect(txt).toContain("1556");
    expect(txt).toContain("7 noches");
  });
});

describe("explainGrid — IA con guarda numérica", () => {
  it("sin LLM → fallback determinista", async () => {
    const r = await explainGrid("MAD", opts);
    expect(r.source).toBe("fallback");
    expect(r.text).toContain("2026-10-12");
  });

  it("LLM con números válidos → source ai, y recibe la pregunta", async () => {
    let seenUser = "";
    const llm = async (_sys: string, user: string) => {
      seenUser = user;
      return "Conviene salir el 2026-10-12 por 7 noches: US$1556, directo.";
    };
    const r = await explainGrid("MAD", opts, llm, "¿qué me conviene?");
    expect(r.source).toBe("ai");
    expect(seenUser).toContain("¿qué me conviene?");
  });

  it("LLM que inventa un número → cae al fallback", async () => {
    const llm = async () => "Salí el 2026-10-12; hay otra opción a US$999 que no existe.";
    const r = await explainGrid("MAD", opts, llm);
    expect(r.source).toBe("fallback");
  });

  it("allowedGridNumbers incluye precios, noches y partes de fecha", () => {
    const allow = allowedGridNumbers(buildGridFactSheet("MAD", opts));
    expect(allow.has(1556)).toBe(true);
    expect(allow.has(7)).toBe(true);
    expect(allow.has(2026)).toBe(true);
    expect(allow.has(12)).toBe(true);
  });
});
