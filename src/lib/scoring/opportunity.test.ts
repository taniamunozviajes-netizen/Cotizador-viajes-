import { describe, it, expect } from "vitest";
import { detectOpportunity, opportunitySignals, quantileSorted } from "./opportunity";

describe("quantileSorted", () => {
  it("interpola cuantiles", () => {
    const s = [10, 20, 30, 40];
    expect(quantileSorted(s, 0)).toBe(10);
    expect(quantileSorted(s, 1)).toBe(40);
    expect(quantileSorted(s, 0.5)).toBe(25);
  });
  it("un solo punto devuelve ese punto", () => {
    expect(quantileSorted([42], 0.25)).toBe(42);
  });
});

describe("detectOpportunity", () => {
  const window = [1000, 1050, 1100, 1200, 1300, 1400]; // mediana ~1150

  it("marca oportunidad cuando el precio está bajo p25 y bien bajo la mediana", () => {
    const r = detectOpportunity(window, 800);
    expect(r.opportunity).toBe(true);
    expect(r.belowMedianFraction).toBeGreaterThan(0.1);
    expect(r.percentile).toBeLessThan(0.25);
  });

  it("NO marca un precio cerca de la mediana", () => {
    expect(detectOpportunity(window, 1150).opportunity).toBe(false);
  });

  it("NO marca el precio más caro", () => {
    expect(detectOpportunity(window, 1400).opportunity).toBe(false);
  });

  it("ventana plana no dispara aunque el value esté en p25", () => {
    const flat = [1000, 1000, 1000, 1000, 1000];
    expect(detectOpportunity(flat, 1000).opportunity).toBe(false);
  });

  it("con menos de minPoints nunca es oportunidad", () => {
    expect(detectOpportunity([1000, 500], 500).opportunity).toBe(false);
  });

  it("ignora valores no finitos o <= 0", () => {
    expect(detectOpportunity(window, 0).opportunity).toBe(false);
    expect(detectOpportunity(window, Number.NaN).opportunity).toBe(false);
  });
});

describe("opportunitySignals", () => {
  it("alinea señales al input, tolerando nulls", () => {
    const values = [1000, 1050, 1100, 1200, 1300, 1400, 700, null];
    const sig = opportunitySignals(values);
    expect(sig).toHaveLength(values.length);
    expect(sig[6].opportunity).toBe(true); // el 700
    expect(sig[7].opportunity).toBe(false); // null
    expect(sig[4].opportunity).toBe(false); // 1300
  });
});
