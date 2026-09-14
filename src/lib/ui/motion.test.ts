import { describe, expect, it } from "vitest";
import { cssTransition, fade, flyKeyframes, reduced, spring } from "./motion";

describe("tokens de movimiento", () => {
  it("lo estructural no rebota; lo lanzado sí, poco", () => {
    expect(spring.panel.bounce).toBe(0);
    expect(spring.snappy.bounce).toBe(0);
    expect(spring.sheet.bounce).toBeGreaterThan(0);
    expect(spring.fly.bounce).toBeLessThanOrEqual(0.15);
  });

  it("las salidas son más cortas que las entradas", () => {
    expect(fade.out.duration).toBeLessThan(fade.in.duration);
  });

  it("reducir movimiento convierte todo en un fundido corto", () => {
    expect(reduced(spring.panel, true)).toMatchObject({ type: "tween", duration: 0.12 });
    expect(reduced(spring.panel, false)).toBe(spring.panel);
  });

  it("transición CSS equivalente", () => {
    expect(cssTransition(spring.panel)).toBe("420ms cubic-bezier(0.32, 0.72, 0, 1)");
    expect(cssTransition(fade.in)).toBe("160ms cubic-bezier(0.16, 1, 0.3, 1)");
  });
});

describe("flyKeyframes", () => {
  it("sale del centro del botón, arquea hacia arriba y termina en el destino", () => {
    const k = flyKeyframes({ left: 100, top: 500, width: 80, height: 30 }, { left: 1200, top: 800, width: 100, height: 40 });
    expect(k[0]).toEqual({ transform: "translate(0px, 0px) scale(1)", opacity: 1 });
    // centro origen (140,515) → centro destino (1250,820): dx 1110, dy 305
    expect(k[2].transform).toBe("translate(1110px, 305px) scale(0.6)");
    const mid = /translate\((-?\d+)px, (-?\d+)px\)/.exec(k[1].transform)!;
    expect(Number(mid[2])).toBeLessThan(305 / 2); // arco: más arriba que la recta
  });
});
