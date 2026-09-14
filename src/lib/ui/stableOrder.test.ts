import { describe, expect, it } from "vitest";
import { EMPTY_ORDER, isStale, stableOrder } from "./stableOrder";

describe("stableOrder", () => {
  it("sin congelar aplica el orden real", () => {
    const s = stableOrder({ order: ["a", "b"], pending: [] }, ["c", "a", "b"], false);
    expect(s).toEqual({ order: ["c", "a", "b"], pending: [] });
  });

  it("congelada: lo que estaba no se mueve y lo nuevo va al final como pendiente", () => {
    const prev = stableOrder(EMPTY_ORDER, ["a", "b", "c"], false);
    const s = stableOrder(prev, ["d", "c", "a", "b"], true);
    expect(s.order).toEqual(["a", "b", "c", "d"]);
    expect(s.pending).toEqual(["d"]);
  });

  it("congelada: lo que desaparece del filtro se va sin reordenar el resto", () => {
    const s = stableOrder({ order: ["a", "b", "c"], pending: [] }, ["c", "a"], true);
    expect(s.order).toEqual(["a", "c"]);
  });

  it("isStale detecta que el orden mostrado no es el real", () => {
    const s = stableOrder({ order: ["a", "b"], pending: [] }, ["b", "a"], true);
    expect(isStale(s, ["b", "a"])).toBe(true);
    expect(isStale(stableOrder(s, ["b", "a"], false), ["b", "a"])).toBe(false);
  });
});
