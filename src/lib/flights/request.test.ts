import { describe, expect, it } from "vitest";
import { marketCurrency, paramsFromInput, type FlightSearchInput } from "./request";

const mockAgency = {
  defaultMarkupPercent: 0,
  defaultFlightMarkupPercent: 0,
  defaultMarket: "AR",
  defaultCurrency: "USD",
  cacheTtlMs: 60_000,
  referenceCacheTtlMs: 120_000,
  flightMarkupPercent: 25,
};

const baseInput: FlightSearchInput = {
  origin: "EZE",
  destination: "MAD",
  departureDate: "2026-11-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
};

describe("request — coherencia market/currency", () => {
  it("marketCurrency devuelve la moneda correcta", () => {
    expect(marketCurrency("AR")).toBe("ARS");
    expect(marketCurrency("ES")).toBe("EUR");
    expect(marketCurrency("US")).toBe("USD");
    expect(marketCurrency("BR")).toBe("BRL");
    expect(marketCurrency("ZZ")).toBe("USD");
  });

  it("deriva la moneda cuando separatesCurrencyFromMarket es false", () => {
    // Si Ignav acopla mercado y moneda, para market=AR la moneda forzada es ARS
    const params = paramsFromInput(
      { ...baseInput, market: "AR", currency: "USD" },
      mockAgency,
      { separatesCurrencyFromMarket: false },
    );
    expect(params.currency).toBe("ARS");
    expect(params.market).toBe("AR");
  });

  it("respeta la moneda si separatesCurrencyFromMarket no es false", () => {
    const params = paramsFromInput(
      { ...baseInput, market: "AR", currency: "USD" },
      mockAgency,
    );
    expect(params.currency).toBe("USD");
  });
});
