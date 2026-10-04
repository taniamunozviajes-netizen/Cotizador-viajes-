import { describe, expect, it, vi } from "vitest";
import { annotateResult, isAnnotated, withAnnotations } from "./annotate";
import { cachedSearcher } from "./dateSources";
import { priceHistoryStore } from "./priceHistory";
import type { FxTable } from "@/lib/pricing/fx";
import type { FlightProvider, FlightResult, FlightSearchParams } from "./types";

const NOW = Date.parse("2026-08-30T00:00:00.000Z");
const table: FxTable = {
  base: "USD",
  rates: {
    USD: { usdPerUnit: 1, asOf: "2026-08-29T00:00:00.000Z" },
    ARS: { usdPerUnit: 0.001, asOf: "2026-08-29T00:00:00.000Z" },
  },
};

function base(overrides: Partial<FlightResult> = {}): FlightResult {
  return {
    id: "x",
    provider: "ignav",
    bookable: true,
    ignavId: "i1",
    price: 1200,
    currency: "USD",
    outbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
    inbound: null,
    bookingUrl: "",
    ...overrides,
  };
}

describe("annotateResult", () => {
  it("reservable → confirmed + sellable; USD priceUsd = price", () => {
    const r = annotateResult(base(), true, table, NOW);
    expect(r.confidence).toBe("confirmed");
    expect(r.kind).toBe("sellable");
    expect(r.priceUsd).toBe(1200);
    expect(r.fxRate).toBe(1);
    expect(r.currencyNormalizedFrom).toBeUndefined();
    expect(r.fetchedAt).toBe("2026-08-30T00:00:00.000Z");
  });

  it("referencia → estimated + reference", () => {
    const r = annotateResult(base({ provider: "itamx", bookable: false }), false, table, NOW);
    expect(r.confidence).toBe("estimated");
    expect(r.kind).toBe("reference");
  });

  it("moneda no-USD → convierte y guarda origen", () => {
    const r = annotateResult(base({ price: 1_500_000, currency: "ARS" }), true, table, NOW);
    expect(r.priceUsd).toBe(1500);
    expect(r.currencyNormalizedFrom).toBe("ARS");
  });

  it("moneda sin tasa → priceUsd null (no adivina), no rompe", () => {
    const r = annotateResult(base({ price: 100, currency: "JPY" }), true, table, NOW);
    expect(r.priceUsd).toBeNull();
    expect(r.fxRate).toBeNull();
  });

  it("no pisa procedencia ya seteada por el provider", () => {
    const r = annotateResult(base({ confidence: "estimated", kind: "reference" }), true, table, NOW);
    expect(r.confidence).toBe("estimated");
    expect(r.kind).toBe("reference");
  });

  it("puebla el objeto provenance con el market y datos de USD", () => {
    const r = annotateResult(base(), true, table, NOW, { market: "ES", requestId: "req-123" });
    expect(r.provenance).toBeDefined();
    expect(r.provenance?.market).toBe("ES");
    expect(r.provenance?.requestId).toBe("req-123");
    expect(r.provenance?.usd.amount).toBe(1200);
    expect(r.provenance?.kind).toBe("sellable");
    expect(r.provenance?.confidence).toBe("confirmed");
  });
});

describe("withAnnotations — idempotente", () => {
  const params = {
    origin: "EZE",
    destination: "MAD",
    departureDate: "2030-01-10",
    adults: 1,
    children: 0,
    infantsInSeat: 0,
    infantsOnLap: 0,
    cabinClass: "economy",
    maxStops: null,
    maxPrice: null,
    market: "US",
    currency: "USD",
  } as FlightSearchParams;

  const leaf = (): FlightProvider =>
    ({
      id: "idem",
      label: "Idem",
      bookable: true,
      capabilities: { priceCalendar: false, nativeMatrix: false, reservableSearch: true },
      search: async () => [
        {
          id: "x1",
          provider: "idem",
          price: 500,
          currency: "USD",
          outbound: {
            carrier: "AA",
            durationMinutes: 600,
            stops: 0,
            segments: [{ from: "EZE", to: "MAD", departsAt: "2030-01-10T10:00:00", arrivesAt: "2030-01-10T22:00:00", carrier: "AA" }],
          },
        } as unknown as FlightResult,
      ],
    }) as unknown as FlightProvider;

  it("anotar dos veces devuelve el mismo provider", () => {
    const once = withAnnotations(leaf());
    expect(isAnnotated(once)).toBe(true);
    expect(withAnnotations(once)).toBe(once);
    expect(isAnnotated(leaf())).toBe(false);
  });

  it("una búsqueda registra sus observaciones UNA sola vez aunque se anote dos veces", async () => {
    const spy = vi.spyOn(priceHistoryStore, "recordFlights").mockImplementation(() => {});
    try {
      const twice = withAnnotations(withAnnotations(leaf()));
      const out = await twice.search(params);
      expect(out).toHaveLength(1);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("cachedSearcher sobre un provider ya anotado no vuelve a anotar", async () => {
    const spy = vi.spyOn(priceHistoryStore, "recordFlights").mockImplementation(() => {});
    try {
      const searcher = cachedSearcher(withAnnotations({ ...leaf(), id: `idem-${Date.now()}` }), 1000);
      await searcher.search(params);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
