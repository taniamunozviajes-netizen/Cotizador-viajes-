import { describe, expect, it } from "vitest";
import { DEFAULT_WEIGHTS, FASTEST_WEIGHTS, resolveWeights } from "./weights";

describe("FASTEST_WEIGHTS", () => {
  it("suma 100 como los demás perfiles", () => {
    const total =
      FASTEST_WEIGHTS.price +
      FASTEST_WEIGHTS.duration +
      FASTEST_WEIGHTS.stops +
      FASTEST_WEIGHTS.schedule +
      FASTEST_WEIGHTS.hotel +
      FASTEST_WEIGHTS.risk;
    expect(total).toBe(100);
  });

  it("pesa la duración por encima del precio (perfil más rápido)", () => {
    expect(FASTEST_WEIGHTS.duration).toBeGreaterThan(FASTEST_WEIGHTS.price);
  });
});

describe("resolveWeights", () => {
  it("sin override devuelve el default", () => {
    expect(resolveWeights()).toEqual(DEFAULT_WEIGHTS);
  });

  it("pisa solo los criterios provistos (parcial)", () => {
    const w = resolveWeights({ price: 70, stops: 30 });
    expect(w.price).toBe(70);
    expect(w.stops).toBe(30);
    expect(w.duration).toBe(DEFAULT_WEIGHTS.duration); // intacto
  });

  it("ignora valores inválidos (negativos / no numéricos)", () => {
    const w = resolveWeights({ price: -5, duration: Number.NaN, hotel: 20 });
    expect(w.price).toBe(DEFAULT_WEIGHTS.price);
    expect(w.duration).toBe(DEFAULT_WEIGHTS.duration);
    expect(w.hotel).toBe(20);
  });
});
