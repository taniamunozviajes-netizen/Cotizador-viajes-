import { describe, expect, it } from "vitest";
import { convert, convertToUsd, STALE_AFTER_HOURS, type FxTable } from "./fx";

const NOW = Date.parse("2026-08-30T00:00:00.000Z");
const fresh = "2026-08-29T00:00:00.000Z"; // 1 día → fresco
const old = "2026-06-01T00:00:00.000Z"; // meses → stale

const table: FxTable = {
  base: "USD",
  rates: {
    USD: { usdPerUnit: 1, asOf: fresh },
    EUR: { usdPerUnit: 1.08, asOf: fresh },
    ARS: { usdPerUnit: 0.001, asOf: fresh },
    BRL: { usdPerUnit: 0.2, asOf: old },
  },
};

describe("convertToUsd", () => {
  it("USD queda igual, tasa 1, ok", () => {
    const r = convertToUsd(table, 1200, "USD", NOW);
    expect(r.amountUsd).toBe(1200);
    expect(r.rate).toBe(1);
    expect(r.ok).toBe(true);
    expect(r.stale).toBe(false);
  });

  it("convierte EUR y ARS a USD (redondeo 2 dec)", () => {
    expect(convertToUsd(table, 1000, "EUR", NOW).amountUsd).toBe(1080);
    expect(convertToUsd(table, 1_500_000, "ARS", NOW).amountUsd).toBe(1500);
  });

  it("normaliza la moneda a mayúsculas y espacios", () => {
    expect(convertToUsd(table, 100, " eur ", NOW).amountUsd).toBe(108);
  });

  it("moneda sin tasa → ok:false, amountUsd null (no adivina)", () => {
    const r = convertToUsd(table, 999, "JPY", NOW);
    expect(r.ok).toBe(false);
    expect(r.amountUsd).toBeNull();
    expect(r.rate).toBeNull();
  });

  it("tasa vieja → stale true pero igual convierte", () => {
    const r = convertToUsd(table, 100, "BRL", NOW);
    expect(r.ok).toBe(true);
    expect(r.amountUsd).toBe(20);
    expect(r.stale).toBe(true);
  });

  it("frescura respeta STALE_AFTER_HOURS (límite)", () => {
    const justOld = new Date(NOW - (STALE_AFTER_HOURS + 1) * 3_600_000).toISOString();
    const t: FxTable = { base: "USD", rates: { X: { usdPerUnit: 2, asOf: justOld } } };
    expect(convertToUsd(t, 1, "X", NOW).stale).toBe(true);
  });
});

describe("convert (cruzada vía USD)", () => {
  it("EUR→ARS pasa por USD", () => {
    // 1 EUR = 1.08 USD; 1 ARS = 0.001 USD → 1.08/0.001 = 1080 ARS
    expect(convert(table, 1, "EUR", "ARS")).toBe(1080);
  });

  it("falta una tasa → null", () => {
    expect(convert(table, 1, "EUR", "JPY")).toBeNull();
  });
});
