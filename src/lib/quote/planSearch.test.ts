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

  it("solo fecha puntual (sin noches, ventana de 1 día) → shape search", () => {
    const plan = planSearch(
      {
        route: { origins: ["EZE"], destinations: ["MIA"] },
        dateWindow: { start: "2026-11-01", windowDays: 1 },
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
        dateWindow: { start: "2026-11-01", windowDays: 1 },
      },
      AGENCY,
    );
    expect(plan.shape).toBe("search");
    expect(plan.estimatedCost.ignavCalls).toBe(4);
  });

  describe("solo ida con ventana (T1.7)", () => {
    const TUC_BUE: QuoteIntent = {
      route: { origins: ["TUC"], destinations: ["BUE"] },
      dateWindow: { start: "2027-01-01", windowDays: 30 },
    };

    it("recorre TODAS las fechas de la ventana, no solo la de inicio", () => {
      const plan = planSearch({ ...TUC_BUE, route: { origins: ["TUC"], destinations: ["AEP"] } }, AGENCY);
      expect(plan.shape).toBe("days");
      expect(plan.executable).toBe(true);
      expect(plan.flight.departureDates).toHaveLength(30);
      expect(plan.flight.departureDates?.[0]).toBe("2027-01-01");
      expect(plan.flight.departureDates?.[29]).toBe("2027-01-30");
      expect(plan.flight.returnDate).toBeUndefined();
      expect(plan.estimatedCost.ignavCalls).toBe(30);
      expect(plan.notice).toContain("recorre las 30 fechas (01/01–30/01)");
    });

    it("BUE se expande a AEP + EZE y el costo lo refleja (y la ficha lo avisa)", () => {
      const plan = planSearch(TUC_BUE, AGENCY);
      expect(plan.flight.destinations).toEqual(["AEP", "EZE"]);
      expect(plan.estimatedCost.ignavCalls).toBe(60);
      expect(plan.estimatedCost.note).toContain("30 fechas × 2 pares");
      expect(plan.notice).toContain("BUE = AEP + EZE");
    });

    it("se recorta al tope de combinaciones y lo dice", () => {
      const plan = planSearch(
        { route: { origins: ["TUC", "COR"], destinations: ["BUE"] }, dateWindow: { start: "2027-01-01", windowDays: 30 } },
        AGENCY,
      );
      // 2 orígenes × 2 aeropuertos de BUE = 4 pares → 15 fechas para no pasar de 60.
      expect(plan.flight.departureDates).toHaveLength(15);
      expect(plan.estimatedCost.ignavCalls).toBe(60);
      expect(plan.notice).toContain("recortado de 30 días");
    });

    it("con noches sigue siendo la grilla de mes, sin expandir la ciudad", () => {
      const plan = planSearch({ ...TUC_BUE, nightsRange: { min: 3, max: 5 } }, AGENCY);
      expect(plan.shape).toBe("month");
      expect(plan.flight.destinations).toEqual(["BUE"]);
      expect(plan.flight.departureDates).toBeUndefined();
    });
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
