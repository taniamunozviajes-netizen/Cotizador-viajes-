import { describe, expect, it } from "vitest";
import { STRATEGIES, applicableStrategies, strategyById } from "./registry";
import type { StrategyContext } from "./types";
import type { QuoteIntent } from "../session";

const intent: QuoteIntent = {
  route: { origins: ["EZE"], destinations: ["MAD"] },
  dateWindow: { start: "2026-11-10", windowDays: 30 },
  nightsRange: { min: 7, max: 10 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};

const ctx = (extra: Partial<StrategyContext> = {}): StrategyContext => ({
  intent,
  origins: ["EZE"],
  destination: "MAD",
  agencyMarket: "US",
  neighbors: { EZE: ["AEP"] },
  ...extra,
});

describe("registro de estrategias", () => {
  it("el ladder viene ordenado por `order`", () => {
    const orders = STRATEGIES.map((s) => s.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  it("los ids son únicos y strategyById los encuentra", () => {
    const ids = STRATEGIES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(strategyById("baseline")?.label).toBe("Baseline");
    expect(strategyById("no-existe" as never)).toBeUndefined();
  });

  // El fix H4: antes TODAS las palancas costaban 8 llamadas, plano.
  it("el costo NO es plano entre palancas", () => {
    const c = ctx({ altMarkets: ["AR"] });
    const costs = STRATEGIES.filter((s) => s.applies(c)).map((s) => s.estimateCost(c));
    expect(new Set(costs).size).toBeGreaterThan(1);
  });

  it("pos-sweep y multi-market cuestan MENOS que un baseline (reusan el barrido)", () => {
    const c = ctx({ altMarkets: ["AR"] });
    const base = strategyById("baseline")!.estimateCost(c);
    expect(strategyById("pos-sweep")!.estimateCost(c)).toBeLessThan(base);
    expect(strategyById("multi-market")!.estimateCost(c)).toBeLessThan(base);
  });

  it("widen-dates y alt-airports cuestan MÁS que un baseline (agrandan el espacio)", () => {
    const c = ctx();
    const base = strategyById("baseline")!.estimateCost(c);
    expect(strategyById("widen-dates")!.estimateCost(c)).toBeGreaterThan(base);
    expect(strategyById("alt-airports")!.estimateCost(c)).toBeGreaterThan(base);
  });

  it("sin mercado alternativo no aplican pos-sweep ni multi-market", () => {
    const ids = applicableStrategies(ctx()).map((s) => s.id);
    expect(ids).not.toContain("pos-sweep");
    expect(ids).not.toContain("multi-market");
    expect(ids).toContain("baseline");
  });

  it("sin vecinos no aplica alt-airports; sin filtros blandos no aplica relax-filters", () => {
    const ids = applicableStrategies(ctx({ neighbors: {} })).map((s) => s.id);
    expect(ids).not.toContain("alt-airports");
    // `intent` no trae preferences ⇒ no hay blandos que aflojar.
    expect(ids).not.toContain("relax-filters");
  });

  it("alt-airports arma el pedido con el origen original MÁS el vecino", () => {
    const plan = strategyById("alt-airports")!.plan(ctx());
    expect(plan.intent.route?.origins).toEqual(expect.arrayContaining(["EZE", "AEP"]));
    expect(plan.market).toBe("US");
  });

  it("pos-sweep cambia el mercado, no el pedido", () => {
    const plan = strategyById("pos-sweep")!.plan(ctx({ altMarkets: ["AR"] }));
    expect(plan.market).toBe("AR");
    expect(plan.intent.route?.origins).toEqual(["EZE"]);
  });
});
