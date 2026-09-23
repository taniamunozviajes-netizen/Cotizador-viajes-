import { beforeEach, describe, expect, it, vi } from "vitest";
import { aggregateSearcher, AggregateTimeout, withTimeout } from "./aggregate";
import { resetMetrics } from "./metrics";
import type { FlightProvider, FlightResult, FlightSearchParams } from "./types";

beforeEach(() => {
  resetMetrics();
});

const dummyParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MAD",
  departureDate: "2026-11-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "AR",
  currency: "USD",
};

const dummyFlight: FlightResult = {
  id: "f1",
  provider: "mock-bookable",
  ignavId: "f1",
  price: 1000,
  currency: "USD",
  outbound: {
    carrier: "IB",
    durationMinutes: 720,
    stops: 0,
    segments: [
      {
        from: "EZE",
        to: "MAD",
        departsAt: "2026-11-10T10:00:00Z",
        arrivesAt: "2026-11-10T22:00:00Z",
        carrier: "IB",
        durationMinutes: 720,
      },
    ],
  },
  inbound: null,
  bookable: true,
  bookingUrl: "",
};

describe("aggregateSearcher", () => {
  it("concatena resultados de múltiples proveedores exitosos", async () => {
    const p1: FlightProvider = {
      id: "p1",
      label: "Provider 1",
      bookable: true,
      capabilities: {
        reservableSearch: true,
        bookingLinks: true,
        priceCalendar: false,
        nativeMatrix: false,
      },
      search: async () => [{ ...dummyFlight, provider: "p1" }],
    };

    const p2: FlightProvider = {
      id: "p2",
      label: "Provider 2",
      bookable: false,
      capabilities: {
        reservableSearch: false,
        bookingLinks: false,
        priceCalendar: true,
        nativeMatrix: false,
      },
      search: async () => [{ ...dummyFlight, id: "f2", provider: "p2", price: 950 }],
    };

    const searcher = aggregateSearcher([p1, p2], {
      bookableTtlMs: 1000,
      referenceTtlMs: 1000,
    });

    const results = await searcher.search(dummyParams);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.provider)).toEqual(["p1", "p2"]);
  });

  it("si un proveedor falla, no aborta a los demás proveedores", async () => {
    const pSuccess: FlightProvider = {
      id: "ok-provider",
      label: "OK",
      bookable: true,
      capabilities: {
        reservableSearch: true,
        bookingLinks: true,
        priceCalendar: false,
        nativeMatrix: false,
      },
      search: async () => [dummyFlight],
    };

    const pFail: FlightProvider = {
      id: "failing-provider",
      label: "Fail",
      bookable: true,
      capabilities: {
        reservableSearch: true,
        bookingLinks: false,
        priceCalendar: false,
        nativeMatrix: false,
      },
      search: async () => {
        throw new Error("Provider API crash");
      },
    };

    const searcher = aggregateSearcher([pSuccess, pFail], {
      bookableTtlMs: 1000,
      referenceTtlMs: 1000,
    });

    const results = await searcher.search(dummyParams);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("f1");
  });

  it("withTimeout aborta y lanza AggregateTimeout al exceder el límite", async () => {
    let wasAborted = false;
    const slowFn = (signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        signal.addEventListener("abort", () => {
          wasAborted = true;
          reject(signal.reason);
        });
        setTimeout(() => resolve("done"), 100);
      });

    await expect(withTimeout(slowFn, 20)).rejects.toThrowError(AggregateTimeout);
    expect(wasAborted).toBe(true);
  });
});
