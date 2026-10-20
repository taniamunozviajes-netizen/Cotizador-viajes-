import { describe, expect, it } from "vitest";
import { planToFormValues } from "./planToForm";
import { planSearch } from "./planSearch";
import type { QuoteIntent } from "./session";

const AGENCY = { market: "US" };

describe("planToFormValues", () => {
  it("plan month → form calendario ITA (mes × noches)", () => {
    const intent: QuoteIntent = {
      route: { origins: ["COR"], destinations: ["MAD"] },
      dateWindow: { start: "2026-10-10", windowDays: 6 },
      nightsRange: { min: 7, max: 10 },
      passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
    };
    const form = planToFormValues(planSearch(intent, AGENCY));
    expect(form.mode).toBe("calendar");
    expect(form.roundTrip).toBe(true);
    expect(form.calMode).toBe("month");
    expect(form.origin).toBe("COR");
    expect(form.destination).toBe("MAD");
    expect(form.departureDate).toBe("2026-10-10");
    expect(form.windowDays).toBe(6);
    expect(form.nightsMin).toBe(7);
    expect(form.nightsMax).toBe(10);
    expect(form.adults).toBe(2);
  });

  it("plan search puntual → form modo búsqueda; multi-aeropuerto con coma", () => {
    const intent: QuoteIntent = {
      route: { origins: ["EZE", "AEP"], destinations: ["MIA"] },
      dateWindow: { start: "2026-11-01", windowDays: 30 },
    };
    const form = planToFormValues(planSearch(intent, AGENCY));
    expect(form.mode).toBe("search");
    expect(form.origin).toBe("EZE, AEP");
    expect(form.destination).toBe("MIA");
    expect(form.departureDate).toBe("2026-11-01");
  });
});

describe("planToFormValues — solo ida con ventana", () => {
  it("plan days → búsqueda de solo ida con la lista de fechas", () => {
    const form = planToFormValues(
      planSearch({ route: { origins: ["TUC"], destinations: ["BUE"] }, dateWindow: { start: "2027-01-01", windowDays: 30 } }, AGENCY),
    );
    expect(form.mode).toBe("search");
    expect(form.roundTrip).toBe(false);
    expect(form.destination).toBe("AEP, EZE");
    expect(form.departureDate).toBe("2027-01-01");
    expect(form.departureDates).toHaveLength(30);
  });
});
