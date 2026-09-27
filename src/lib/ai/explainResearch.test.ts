import { describe, expect, it } from "vitest";
import {
  buildResearchFactSheet,
  templateResearchExplanation,
  allowedResearchNumbers,
  explainResearch,
  type ChampionInput,
} from "./explainResearch";

const champs: ChampionInput[] = [
  { destination: "MAD", priceUsd: 1831, stops: 0, durationMinutes: 1181, confidence: "confirmed" },
  { destination: "BCN", priceUsd: 1604, stops: 0, durationMinutes: 1077, confidence: "confirmed" },
];

describe("buildResearchFactSheet", () => {
  it("ordena por precio y calcula deltas vs el más barato", () => {
    const fs = buildResearchFactSheet(champs);
    expect(fs.cheapest?.destination).toBe("BCN");
    expect(fs.picks[0].deltaVsCheapestUsd).toBe(0);
    expect(fs.picks[1].destination).toBe("MAD");
    expect(fs.picks[1].deltaVsCheapestUsd).toBe(1831 - 1604);
  });
});

describe("templateResearchExplanation", () => {
  it("nombra el destino más barato y el delta del otro", () => {
    const txt = templateResearchExplanation(buildResearchFactSheet(champs));
    expect(txt).toContain("BCN");
    expect(txt).toContain("1604");
    expect(txt).toContain("227"); // delta
  });
  it("sin campeones → mensaje vacío claro", () => {
    expect(templateResearchExplanation(buildResearchFactSheet([]))).toContain("No hay");
  });
});

describe("explainResearch — IA con guarda numérica", () => {
  it("sin LLM → fallback determinista", async () => {
    const r = await explainResearch(champs);
    expect(r.source).toBe("fallback");
    expect(r.text).toContain("BCN");
  });

  it("LLM con números válidos → source ai", async () => {
    const llm = async () => "BCN es el más barato a US$1604; MAD cuesta US$227 más pero también es directo.";
    const r = await explainResearch(champs, llm);
    expect(r.source).toBe("ai");
  });

  it("LLM que inventa un número → cae al fallback", async () => {
    const llm = async () => "BCN a US$1604, pero por US$999 más hay una mejor."; // 999 no está en el factsheet
    const r = await explainResearch(champs, llm);
    expect(r.source).toBe("fallback");
  });

  it("pasa la pregunta del vendedor al prompt del LLM", async () => {
    let seenUser = "";
    const llm = async (_sys: string, user: string) => {
      seenUser = user;
      return "BCN es el más barato a US$1604; conviene por precio.";
    };
    const r = await explainResearch(champs, llm, "¿qué me conviene?");
    expect(r.source).toBe("ai");
    expect(seenUser).toContain("¿qué me conviene?");
  });

  it("allowedResearchNumbers incluye precios y deltas", () => {
    const allow = allowedResearchNumbers(buildResearchFactSheet(champs));
    expect(allow.has(1604)).toBe(true);
    expect(allow.has(1831)).toBe(true);
    expect(allow.has(227)).toBe(true);
  });
});

describe("allowedResearchNumbers — diferencias verdaderas", () => {
  it("acepta diferencia en minutos y delta redondeado, rechaza inventados", async () => {
    const { allowedResearchNumbers, buildResearchFactSheet } = await import("./explainResearch");
    const { validateNumbers } = await import("./factsheet");
    const allow = allowedResearchNumbers(buildResearchFactSheet([
      { destination: "MAD", priceUsd: 1121, stops: 1, durationMinutes: 1666, confidence: "confirmed" },
      { destination: "BCN", priceUsd: 1513, stops: 1, durationMinutes: 1500, confidence: "confirmed" },
    ]));
    expect(validateNumbers("MAD tarda 166 minutos más; BCN cuesta casi 400 más", allow)).toBe(true);
    expect(validateNumbers("BCN cuesta 250 más", allow)).toBe(false);
  });
});
