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
import { emptyContext, type PriceContext } from "@/lib/flights/priceIntelligence";

const A: ScoreCandidate = { id: "A", priceUsd: 460, durationMinutes: 770, stops: 1, overnight: false, selfTransfer: false, confidence: "confirmed" };
const B: ScoreCandidate = { id: "B", priceUsd: 712, durationMinutes: 589, stops: 0, overnight: false, selfTransfer: false, confidence: "confirmed" };
// C (cara) ensancha el rango de precio para que B gane "mejor en general" (como en la UI real).
const C: ScoreCandidate = { id: "C", priceUsd: 1200, durationMinutes: 700, stops: 1, overnight: false, selfTransfer: false, confidence: "confirmed" };

const ranking = score([A, B, C], { weights: DEFAULT_WEIGHTS });
const fs = buildFactSheet(ranking);

describe("buildFactSheet", () => {
  it("expone las vistas con precios redondeados y delta", () => {
    expect(fs.currency).toBe("USD");
    expect(fs.cheapest?.priceUsd).toBe(460);
    expect(fs.cheapest?.deltaVsCheapestUsd).toBe(0);
    expect(fs.cheapestWithBaggage).toBeNull();
    expect(fs.bestOverall?.priceUsd).toBe(712);
    expect(fs.bestOverall?.deltaVsCheapestUsd).toBe(252);
  });

  it("puebla cheapestWithBaggage cuando hay opciones con equipaje", () => {
    const withBag: ScoreCandidate = { ...B, priceUsd: 500, hasCheckedBag: true };
    const r = score([A, withBag], { weights: DEFAULT_WEIGHTS });
    const sheet = buildFactSheet(r);
    expect(sheet.cheapestWithBaggage?.priceUsd).toBe(500);
    expect(sheet.cheapestWithBaggage?.id).toBe("B");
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

describe("contexto histórico en el FactSheet (F7)", () => {
  const ctx: PriceContext = {
    source: "own-history",
    kind: "dato",
    sampleSize: 42,
    percentile: 0.2,
    medianUsd: 880,
    minUsd: 400,
    maxUsd: 1500,
    trend: "down",
    lookbackDays: 90,
  };

  it("un contexto SIN muestra no entra al FactSheet: no hay nada que citar", () => {
    const sinDatos = buildFactSheet(ranking, emptyContext("sample-too-small", 3));
    expect(sinDatos.priceContext).toBeNull();
    // Y el fallback determinista tampoco habla de histórico.
    expect(templateExplanation(sinDatos)).not.toMatch(/histórico|percentil/i);
  });

  it("sin contexto, el FactSheet y la explicación quedan como antes", () => {
    expect(buildFactSheet(ranking).priceContext).toBeNull();
    expect(templateExplanation(buildFactSheet(ranking))).not.toMatch(/percentil/i);
  });

  it("con muestra, los números del contexto pasan a ser citables", () => {
    const allowed = allowedNumbers(buildFactSheet(ranking, ctx));
    expect(allowed.has(42)).toBe(true); // sampleSize
    expect(allowed.has(90)).toBe(true); // lookbackDays
    expect(allowed.has(20)).toBe(true); // percentil como entero
    expect(allowed.has(880)).toBe(true); // mediana
  });

  it("un número que NO está en el contexto sigue siendo inventado", () => {
    const allowed = allowedNumbers(buildFactSheet(ranking, ctx));
    expect(validateNumbers("El histórico marca una mediana de USD 777.", allowed)).toBe(false);
  });

  it("la explicación determinista cita el percentil CON su tamaño de muestra", () => {
    const text = templateExplanation(buildFactSheet(ranking, ctx));
    expect(text).toMatch(/percentil 20/);
    expect(text).toMatch(/42 observaciones/);
    expect(text).toMatch(/barato/); // percentil 20 = barato
    expect(text).toMatch(/bajando/); // trend "down"
  });

  it("todo lo que dice la explicación determinista es citable (no se contradice con la guarda)", () => {
    const sheet = buildFactSheet(ranking, ctx);
    expect(validateNumbers(templateExplanation(sheet), allowedNumbers(sheet))).toBe(true);
  });
});

describe("FactSheet — escala más corta", () => {
  it("la expone con sus minutos citables y la menciona el fallback", () => {
    const base = { durationMinutes: 600, stops: 1, overnight: false, selfTransfer: false };
    const r = score(
      [
        { id: "barata", priceUsd: 300, longestLayoverHours: 7.5, ...base },
        { id: "corta", priceUsd: 420, longestLayoverHours: 0.75, ...base },
      ],
      { weights: { ...DEFAULT_WEIGHTS, price: 100, duration: 0, stops: 0, schedule: 0, hotel: 0, risk: 0 } },
    );
    const fs = buildFactSheet(r);
    expect(fs.shortestLayover).toMatchObject({ id: "corta", priceUsd: 420, longestLayoverMinutes: 45 });
    expect(fs.cheapest?.longestLayoverMinutes).toBe(450);
    const text = templateExplanation(fs);
    expect(text).toContain("escala más corta espera 45m y cuesta USD 420");
    expect(validateNumbers(text, allowedNumbers(fs))).toBe(true);
  });
});
