import { describe, expect, it } from "vitest";
import { planSearch } from "./planSearch";
import type { QuoteIntent } from "./session";

const AGENCY = { market: "US" };

const MONTH_INTENT: QuoteIntent = {
  route: { origins: ["COR"], destinations: ["MAD"] },
  dateWindow: { start: "2026-10-10", windowDays: 6 },
  nightsRange: { min: 7, max: 10 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
  preferences: { weights: { price: 60, duration: 15, stops: 15, schedule: 10, hotel: 0, risk: 0 }, constraints: { budgetUsdMax: 5000 } },
};

describe("planSearch", () => {
  it("ventana + rango de noches → shape month con body correcto", () => {
    const plan = planSearch(MONTH_INTENT, AGENCY);
    expect(plan.shape).toBe("month");
    expect(plan.executable).toBe(true);
    expect(plan.flight.departureDate).toBe("2026-10-10");
    expect(plan.flight.windowDays).toBe(6);
    expect(plan.flight.nightsMin).toBe(7);
    expect(plan.flight.nightsMax).toBe(10);
    expect(plan.flight.adults).toBe(2);
    expect(plan.flight.market).toBe("US");
  });

  it("estimatedCost del modo mes = verificación top-K", () => {
    const plan = planSearch(MONTH_INTENT, AGENCY);
    expect(plan.estimatedCost.ignavCalls).toBe(8);
    expect(plan.estimatedCost.note).toContain("Ignav");
  });

  it("solo fecha puntual (sin noches) → shape search", () => {
    const plan = planSearch(
      {
        route: { origins: ["EZE"], destinations: ["MIA"] },
        dateWindow: { start: "2026-11-01", windowDays: 30 },
      },
      AGENCY,
    );
    expect(plan.shape).toBe("search");
    expect(plan.executable).toBe(true);
    expect(plan.flight.windowDays).toBeUndefined();
    expect(plan.estimatedCost.ignavCalls).toBe(1);
  });

  it("estima combos por multi-aeropuerto en modo search", () => {
    const plan = planSearch(
      {
        route: { origins: ["EZE", "AEP"], destinations: ["MIA", "FLL"] },
        dateWindow: { start: "2026-11-01", windowDays: 30 },
      },
      AGENCY,
    );
    expect(plan.shape).toBe("search");
    expect(plan.estimatedCost.ignavCalls).toBe(4);
  });

  it("sin ruta → no ejecutable, falta 'ruta'", () => {
    const plan = planSearch(
      { dateWindow: { start: "2026-10-10", windowDays: 6 }, nightsRange: { min: 7, max: 10 } },
      AGENCY,
    );
    expect(plan.executable).toBe(false);
    expect(plan.missing).toContain("ruta");
  });

  it("sin fecha → no ejecutable, falta 'fecha'", () => {
    const plan = planSearch({ route: { origins: ["COR"], destinations: ["MAD"] } }, AGENCY);
    expect(plan.executable).toBe(false);
    expect(plan.missing).toContain("fecha");
  });

  it("hotel: destino + huéspedes; fechas concretas solo si noches fijas", () => {
    const fixed = planSearch(
      {
        route: { origins: ["COR"], destinations: ["MAD"] },
        dateWindow: { start: "2026-10-10", windowDays: 1 },
        nightsRange: { min: 7, max: 7 },
        passengers: { adults: 2, children: 1, infantsInSeat: 0, infantsOnLap: 0 },
      },
      AGENCY,
    );
    expect(fixed.hotel?.destination).toBe("MAD");
    expect(fixed.hotel?.guests).toBe(3);
    expect(fixed.hotel?.checkIn).toBe("2026-10-10");
    expect(fixed.hotel?.checkOut).toBe("2026-10-17");

    // Rango de noches (7-10) → sin fechas concretas de hotel (las fija el pick).
    expect(planSearch(MONTH_INTENT, AGENCY).hotel?.checkIn).toBeUndefined();
  });
});
