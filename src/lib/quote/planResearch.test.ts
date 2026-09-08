import { describe, expect, it } from "vitest";
import { planResearch, totalEstimatedCalls } from "./planResearch";
import type { QuoteIntent } from "./session";

const agency = { market: "US" };

/** Intent multi-destino en modo mes (ventana + rango de noches). */
const monthIntent: QuoteIntent = {
  route: { origins: ["COR"], destinations: ["MAD", "BCN", "FCO", "LHR"] },
  dateWindow: { start: "2026-10-10", windowDays: 30 },
  nightsRange: { min: 7, max: 10 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};

describe("planResearch — una movida por destino", () => {
  it("emite una movida por destino, cada una con un solo destino", () => {
    const plan = planResearch(monthIntent, agency, { maxDestinations: 4 });
    expect(plan.moves).toHaveLength(4);
    for (const m of plan.moves) {
      expect(m.plan.flight.destinations).toEqual([m.destination]);
      expect(m.plan.shape).toBe("month");
    }
  });

  it("reusa el costo de planSearch por movida y lo suma", () => {
    const plan = planResearch(monthIntent, agency, { maxDestinations: 4 });
    // Modo mes: cada movida ≈ MONTH_TOP_K (8) llamadas Ignav.
    expect(plan.moves[0].estimatedCalls).toBeGreaterThan(0);
    expect(totalEstimatedCalls(plan)).toBe(
      plan.moves.reduce((a, m) => a + m.estimatedCalls, 0),
    );
  });
});

describe("planResearch — cap de destinos (guarda de Fase 1)", () => {
  it("recorta a maxDestinations y lo marca", () => {
    const plan = planResearch(monthIntent, agency, { maxDestinations: 2 });
    expect(plan.moves).toHaveLength(2);
    expect(plan.destinationsRequested).toBe(4);
    expect(plan.cappedDestinations).toBe(true);
    expect(plan.moves.map((m) => m.destination)).toEqual(["MAD", "BCN"]);
  });

  it("default de 3 destinos cuando no se pasa opción", () => {
    const plan = planResearch(monthIntent, agency);
    expect(plan.moves).toHaveLength(3);
    expect(plan.cappedDestinations).toBe(true);
  });

  it("sin recorte cuando hay pocos destinos", () => {
    const two: QuoteIntent = { ...monthIntent, route: { origins: ["COR"], destinations: ["MAD", "BCN"] } };
    const plan = planResearch(two, agency, { maxDestinations: 3 });
    expect(plan.cappedDestinations).toBe(false);
    expect(plan.moves).toHaveLength(2);
  });
});

describe("planResearch — ejecutabilidad", () => {
  it("sin ruta → no ejecutable, missing incluye 'ruta'", () => {
    const plan = planResearch({ dateWindow: { start: "2026-10-10", windowDays: 30 } }, agency);
    expect(plan.executable).toBe(false);
    expect(plan.missing).toContain("ruta");
    expect(plan.moves).toHaveLength(0);
  });

  it("sin fecha → no ejecutable, missing incluye 'fecha'", () => {
    const plan = planResearch(
      { route: { origins: ["COR"], destinations: ["MAD"] } },
      agency,
    );
    expect(plan.executable).toBe(false);
    expect(plan.missing).toContain("fecha");
  });

  it("ruta + fecha → ejecutable", () => {
    const plan = planResearch(monthIntent, agency);
    expect(plan.executable).toBe(true);
    expect(plan.missing).toHaveLength(0);
  });
});
