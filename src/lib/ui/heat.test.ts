import { describe, expect, it } from "vitest";
import { heatScale } from "./heat";

describe("heatScale", () => {
  it("5 bandas por cuantil, monótonas", () => {
    const prices = [100, 110, 120, 130, 140, 150, 160, 170, 180, 190];
    const s = heatScale(prices);
    const levels = prices.map(s.level);
    expect(levels[0]).toBe(1);
    expect(levels[9]).toBe(5);
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThanOrEqual(levels[i - 1]);
    // cada banda tiene ~la misma cantidad de celdas
    const counts = [1, 2, 3, 4, 5].map((b) => levels.filter((l) => l === b).length);
    expect(counts).toEqual([2, 2, 2, 2, 2]);
    expect(s.min).toBe(100);
    expect(s.max).toBe(190);
    expect(s.median).toBe(145);
  });

  it("un outlier caro NO aplana el mapa (terciles del rango sí lo hacían)", () => {
    const prices = [1180, 1195, 1240, 1265, 1290, 1310, 1350, 1390, 1420, 9000];
    const s = heatScale(prices);
    const levels = prices.slice(0, 9).map(s.level);
    // con terciles del rango, los 9 primeros caían todos en "barato"
    expect(new Set(levels).size).toBeGreaterThanOrEqual(4);
    expect(s.level(9000)).toBe(5);
  });

  it("precios iguales o uno solo: banda 1; vacío no rompe", () => {
    expect(heatScale([500, 500, 500]).level(500)).toBe(1);
    expect(heatScale([500]).level(500)).toBe(1);
    const empty = heatScale([]);
    expect(empty.count).toBe(0);
    expect(empty.level(1)).toBe(1);
  });
});
