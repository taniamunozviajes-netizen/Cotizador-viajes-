import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gflightsCalendar } from "./gflightsCalendar";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-10-05",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

describe("gflightsCalendar (mock)", () => {
  const prev = process.env.GFLIGHTS_USE_MOCK;
  beforeEach(() => {
    process.env.GFLIGHTS_USE_MOCK = "true";
  });
  afterEach(() => {
    process.env.GFLIGHTS_USE_MOCK = prev;
  });

  it("devuelve celdas en orden de fecha y marca la más barata", async () => {
    const days = 10;
    const cal = await gflightsCalendar(params, days);

    expect(cal.days).toHaveLength(days);
    // ordenado por fecha ascendente
    for (let i = 1; i < cal.days.length; i++) {
      expect(cal.days[i].date > cal.days[i - 1].date).toBe(true);
    }
    // el mock siempre trae precio
    expect(cal.days.every((d) => d.price !== null)).toBe(true);

    // la fecha marcada como más barata coincide con el mínimo real
    const min = Math.min(...cal.days.map((d) => d.price as number));
    expect(cal.cheapestPrice).toBe(min);
    expect(cal.days.find((d) => d.date === cal.cheapestDate)?.price).toBe(min);
  });

  it("las celdas son de referencia (bookable=false, sin markup)", async () => {
    const cal = await gflightsCalendar(params, 5);
    const withResult = cal.days.find((d) => d.result);
    expect(withResult?.result?.provider).toBe("gflights");
    expect(withResult?.result?.bookable).toBe(false);
    expect(withResult?.result?.priceBreakdown?.markup).toBe(0);
  });
});
