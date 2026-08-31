import { describe, expect, it } from "vitest";
import {
  allowedNumbers,
  buildFactSheet,
  durationLabel,
  templateExplanation,
  validateNumbers,
} from "./factsheet";
import { score } from "@/lib/scoring/engine";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { ScoreCandidate } from "@/lib/scoring/types";

const A: ScoreCandidate = { id: "A", priceUsd: 460, durationMinutes: 770, stops: 1, overnight: false, selfTransfer: false, confidence: "confirmed" };
const B: ScoreCandidate = { id: "B", priceUsd: 712, durationMinutes: 589, stops: 0, overnight: false, selfTransfer: false, confidence: "confirmed" };
// C (cara) ensancha el rango de precio para que B gane "mejor en general" (como en la UI real).
const C: ScoreCandidate = { id: "C", priceUsd: 1200, durationMinutes: 700, stops: 1, overnight: false, selfTransfer: false, confidence: "confirmed" };

const ranking = score([A, B, C], { weights: DEFAULT_WEIGHTS });
const fs = buildFactSheet(ranking);

describe("buildFactSheet", () => {
  it("expone las 4 vistas con precios redondeados y delta", () => {
    expect(fs.currency).toBe("USD");
    expect(fs.cheapest?.priceUsd).toBe(460);
    expect(fs.cheapest?.deltaVsCheapestUsd).toBe(0);
    expect(fs.bestOverall?.priceUsd).toBe(712);
    expect(fs.bestOverall?.deltaVsCheapestUsd).toBe(252);
  });
});

describe("durationLabel", () => {
  it("formatea minutos a Xh Ym", () => {
    expect(durationLabel(770)).toBe("12h 50m");
    expect(durationLabel(600)).toBe("10h");
    expect(durationLabel(null)).toBe("");
  });
});

describe("templateExplanation", () => {
  it("compara la más barata con la mejor y expone el delta", () => {
    const t = templateExplanation(fs);
    expect(t).toContain("USD 460");
    expect(t).toContain("USD 252");
    expect(t).toContain("directo");
  });
});

describe("allowedNumbers + validateNumbers (guarda anti-alucinación)", () => {
  it("acepta un texto que solo usa números del FactSheet", () => {
    const allowed = allowedNumbers(fs);
    expect(validateNumbers("Por USD 252 más (USD 712) es directo, 9h 49m.", allowed)).toBe(true);
  });

  it("rechaza un número inventado (no está en el FactSheet)", () => {
    const allowed = allowedNumbers(fs);
    expect(validateNumbers("La mejor cuesta USD 999.", allowed)).toBe(false);
  });

  it("tolera separador de miles", () => {
    const big = buildFactSheet(score(
      [{ ...A, priceUsd: 1200 }, { ...B, priceUsd: 3450 }],
      { weights: DEFAULT_WEIGHTS },
    ));
    expect(validateNumbers("Cuesta USD 1.200.", allowedNumbers(big))).toBe(true);
  });

  it("texto sin números siempre es válido", () => {
    expect(validateNumbers("La directa conviene por comodidad.", allowedNumbers(fs))).toBe(true);
  });
});
