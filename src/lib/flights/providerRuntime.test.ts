import { beforeEach, describe, expect, it, vi } from "vitest";
import { cacheClear } from "@/lib/cache";
import { cachedSearcher } from "./dateSources";
import { FAILURE_THRESHOLD, isCircuitOpen, providerMetric, recordProviderCall, resetMetrics } from "./metrics";
import { priceHistoryStore } from "./priceHistory";
import { guardedSearcher } from "./providerRuntime";
import type { FlightProvider, FlightResult, FlightSearchParams } from "./types";

// Sin cache en disco ni histórico: estos tests no escriben datos.
vi.mock("@/lib/persistentCache", async () => {
  const { cached } = await import("@/lib/cache");
  return { cachedPersistent: cached };
});

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2030-01-10",
  returnDate: "2030-01-17",
  adults: 2,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: null,
  market: "US",
  currency: "USD",
};

const flight = {
  id: "f1",
  provider: "rt",
  price: 900,
  currency: "USD",
  outbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
} as unknown as FlightResult;

function provider(search: FlightProvider["search"], bookable = true): FlightProvider {
  return {
    id: "rt",
    label: "RT",
    bookable,
    capabilities: { priceCalendar: false, nativeMatrix: false, reservableSearch: bookable, bookingLinks: false },
    search,
  };
}

beforeEach(() => {
  resetMetrics();
  cacheClear();
  vi.spyOn(priceHistoryStore, "recordFlights").mockImplementation(() => {});
});

describe("guardedSearcher — cadena común", () => {
  it("anota, cachea y registra ok con su latencia", async () => {
    const search = vi.fn(async () => [flight]);
    const s = guardedSearcher(provider(search), { ttlMs: 60_000 });
    const a = await s.search(params);
    const b = await s.search(params);
    expect(a[0].provenance?.kind).toBe("sellable"); // anotado
    expect(b).toEqual(a);
    expect(search).toHaveBeenCalledTimes(1); // la segunda salió del cache
    expect(providerMetric("rt")).toMatchObject({ ok: 2, failed: 0, lastStatus: "ok" });
  });

  it("dos búsquedas idénticas simultáneas = un solo request al proveedor", async () => {
    const search = vi.fn(() => new Promise<FlightResult[]>((r) => setTimeout(() => r([flight]), 20)));
    const s = guardedSearcher(provider(search), { ttlMs: 60_000 });
    await Promise.all([s.search(params), s.search(params)]);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("registra la falla (con su mensaje) y la propaga", async () => {
    const s = guardedSearcher(provider(async () => { throw new Error("boom"); }), { ttlMs: 1000 });
    await expect(s.search(params)).rejects.toThrow("boom");
    expect(providerMetric("rt")).toMatchObject({ failed: 1, lastStatus: "error" });
    expect(providerMetric("rt").lastFailure?.error).toBe("boom");
  });

  it("el timeout corta el signal del proveedor y se registra como timeout", async () => {
    let seen: AbortSignal | undefined;
    const s = guardedSearcher(
      provider((_p, ctx) => {
        seen = ctx?.signal;
        return new Promise<FlightResult[]>((_r, rej) => ctx?.signal?.addEventListener("abort", () => rej(new Error("cortado"))));
      }),
      { ttlMs: 1000, timeoutMs: 20 },
    );
    await expect(s.search(params)).rejects.toMatchObject({ name: "AggregateTimeout" });
    expect(seen?.aborted).toBe(true);
    expect(providerMetric("rt").lastStatus).toBe("timeout");
  });

  it("con el circuito abierto no llama (búsqueda principal)", async () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) recordProviderCall("rt", "error", 10, "x");
    expect(isCircuitOpen("rt")).toBe(true);
    const search = vi.fn(async () => [flight]);
    expect(await guardedSearcher(provider(search), { ttlMs: 1000 }).search(params)).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });
});

describe("cachedSearcher (búsquedas por fecha) — ahora deja huella en el semáforo", () => {
  it("las verificaciones de la grilla cuentan en las métricas", async () => {
    const s = cachedSearcher(provider(async () => [flight]), 60_000);
    await s.search(params);
    await s.search({ ...params, departureDate: "2030-01-11" });
    expect(providerMetric("rt").calls).toBe(2);
  });

  it("no saltea por circuito abierto: prefiere intentar a dejar celdas vacías", async () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) recordProviderCall("rt", "error", 10, "x");
    const search = vi.fn(async () => [flight]);
    const out = await cachedSearcher(provider(search), 60_000).search(params);
    expect(search).toHaveBeenCalledTimes(1);
    expect(out).toHaveLength(1);
    expect(isCircuitOpen("rt")).toBe(false); // el ok lo cierra
  });

  it("una ruta sin vuelos no abre el circuito de un reservable", async () => {
    const s = cachedSearcher(provider(async () => []), 60_000);
    for (let d = 10; d < 20; d++) await s.search({ ...params, departureDate: `2030-02-${d}` });
    expect(isCircuitOpen("rt")).toBe(false);
  });
});
