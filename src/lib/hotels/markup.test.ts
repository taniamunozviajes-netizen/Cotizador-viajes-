import { afterEach, describe, expect, it } from "vitest";
import {
  applyMarkup,
  breakdownFromNetGross,
  resolveMarkupPercent,
} from "./markup";

describe("applyMarkup", () => {
  it("calcula gross y ganancia a partir del neto y el porcentaje", () => {
    const b = applyMarkup(100, 15, "USD");
    expect(b.net).toBe(100);
    expect(b.markup).toBe(15);
    expect(b.gross).toBe(115);
    expect(b.markupPercent).toBe(15);
    expect(b.currency).toBe("USD");
  });

  it("redondea a 2 decimales", () => {
    const b = applyMarkup(99.99, 12.5, "USD");
    expect(b.markup).toBe(12.5);
    expect(b.gross).toBe(112.49);
  });

  it("con markup 0 el gross iguala al neto", () => {
    const b = applyMarkup(200, 0, "USD");
    expect(b.gross).toBe(200);
    expect(b.markup).toBe(0);
  });
});

describe("breakdownFromNetGross", () => {
  it("deriva markup y porcentaje efectivo cuando el proveedor da net y gross", () => {
    const b = breakdownFromNetGross(100, 120, "USD");
    expect(b.markup).toBe(20);
    expect(b.markupPercent).toBe(20);
  });

  it("maneja net = 0 sin dividir por cero", () => {
    const b = breakdownFromNetGross(0, 0, "USD");
    expect(b.markupPercent).toBe(0);
  });
});

describe("resolveMarkupPercent", () => {
  afterEach(() => {
    delete process.env.MARKUP_DEFAULT_PERCENT;
  });

  it("usa el override cuando es un número válido >= 0", () => {
    expect(resolveMarkupPercent(25)).toBe(25);
    expect(resolveMarkupPercent(0)).toBe(0);
  });

  it("cae al default de la agencia cuando el override es inválido o ausente", () => {
    process.env.MARKUP_DEFAULT_PERCENT = "18";
    expect(resolveMarkupPercent(undefined)).toBe(18);
    expect(resolveMarkupPercent(null)).toBe(18);
    expect(resolveMarkupPercent(-5)).toBe(18);
    expect(resolveMarkupPercent(Number.NaN)).toBe(18);
  });
});
