import { describe, expect, it } from "vitest";
import { ResearchBudget, DEFAULT_RESEARCH_BUDGET } from "./researchBudget";

/** Reloj controlable para los tests de tiempo de reloj. */
function fakeClock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("ResearchBudget — llamadas por proveedor", () => {
  it("canAfford es true mientras entre en el tope", () => {
    const b = new ResearchBudget({ maxCallsByProvider: { ignav: 40 }, maxWallClockMs: 10_000, maxDestinations: 3 });
    expect(b.canAfford("ignav", 8)).toBe(true);
    b.spend("ignav", 32);
    expect(b.canAfford("ignav", 8)).toBe(true); // 32 + 8 = 40, entra justo
    expect(b.canAfford("ignav", 9)).toBe(false); // 41 > 40
  });

  it("spend acumula por proveedor", () => {
    const b = new ResearchBudget({ maxCallsByProvider: { ignav: 40 }, maxWallClockMs: 10_000, maxDestinations: 3 });
    b.spend("ignav", 8);
    b.spend("ignav", 8);
    expect(b.spentOf("ignav")).toBe(16);
  });

  it("un proveedor SIN tope declarado es ilimitado", () => {
    const b = new ResearchBudget({ maxCallsByProvider: { ignav: 40 }, maxWallClockMs: 10_000, maxDestinations: 3 });
    expect(b.canAfford("gflights", 999)).toBe(true);
  });
});

describe("ResearchBudget — tiempo de reloj", () => {
  it("expired corta cuando pasa el tope, y bloquea nuevo gasto", () => {
    const clk = fakeClock();
    const b = new ResearchBudget({ maxCallsByProvider: { ignav: 40 }, maxWallClockMs: 5_000, maxDestinations: 3 }, clk.now);
    expect(b.expired()).toBe(false);
    expect(b.canAfford("ignav", 1)).toBe(true);
    clk.advance(5_000);
    expect(b.expired()).toBe(true);
    expect(b.canAfford("ignav", 1)).toBe(false); // tiempo agotado bloquea todo
  });

  it("timeLeftMs decrece con el reloj y no baja de 0", () => {
    const clk = fakeClock();
    const b = new ResearchBudget({ maxCallsByProvider: {}, maxWallClockMs: 5_000, maxDestinations: 3 }, clk.now);
    expect(b.timeLeftMs()).toBe(5_000);
    clk.advance(3_000);
    expect(b.timeLeftMs()).toBe(2_000);
    clk.advance(9_000);
    expect(b.timeLeftMs()).toBe(0);
  });

  it("snapshot refleja gasto y tiempo transcurrido", () => {
    const clk = fakeClock();
    const b = new ResearchBudget({ maxCallsByProvider: { ignav: 40 }, maxWallClockMs: 10_000, maxDestinations: 3 }, clk.now);
    b.spend("ignav", 8);
    clk.advance(1_200);
    const s = b.snapshot();
    expect(s.callsByProvider).toEqual({ ignav: 8 });
    expect(s.elapsedMs).toBe(1_200);
    expect(s.expired).toBe(false);
  });
});

describe("ResearchBudget — gasto monetario (maxSpendUsd)", () => {
  it("frena cuando el gasto acumulado excede maxSpendUsd", () => {
    const b = new ResearchBudget({
      maxCallsByProvider: { ignav: 100 },
      maxWallClockMs: 10_000,
      maxDestinations: 3,
      maxSpendUsd: 0.01,
      costPerCallUsd: { ignav: 0.002 },
    });

    expect(b.canAfford("ignav", 4)).toBe(true); // 4 * 0.002 = 0.008 <= 0.01
    b.spend("ignav", 4);
    expect(b.totalSpendUsd()).toBe(0.008);

    expect(b.canAfford("ignav", 2)).toBe(false); // 0.008 + 0.004 = 0.012 > 0.01
    expect(b.canAfford("ignav", 1)).toBe(true); // 0.008 + 0.002 = 0.010 <= 0.01

    const snap = b.snapshot();
    expect(snap.spendUsd).toBe(0.008);
  });
});

describe("ResearchBudget — destinos", () => {
  it("destinationsAllowed refleja el límite", () => {
    const b = new ResearchBudget({ maxCallsByProvider: {}, maxWallClockMs: 10_000, maxDestinations: 2 });
    expect(b.destinationsAllowed()).toBe(2);
  });

  it("el default de Fase 1 es conservador", () => {
    expect(DEFAULT_RESEARCH_BUDGET.maxDestinations).toBe(3);
    expect(DEFAULT_RESEARCH_BUDGET.maxCallsByProvider.ignav).toBeGreaterThan(0);
  });
});
