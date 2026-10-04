/**
 * Cancelación de punta a punta en los pipelines: abortar el signal corta las
 * búsquedas en vuelo y evita que arranque la etapa siguiente.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { agencyConfig } from "@/lib/config";
import { aggregateSearcher } from "./aggregate";
import { providerMetric, resetMetrics } from "./metrics";
import { runMonthDiscovery, verifyTopK } from "./monthDiscovery";
import { runMultiSearch } from "./multiSearch";
import { assembleDiscoveryGrid } from "./discovery";
import { runResearchWithDirector } from "@/lib/quote/runResearch";
import type { QuoteIntent } from "@/lib/quote/session";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

// Sin cache en disco: estos tests no deben escribir en .cache/ del repo.
vi.mock("@/lib/persistentCache", () => ({
  cachedPersistent: <T>(_key: string, _ttl: number, producer: () => Promise<T>) => producer(),
}));

const agency = {
  defaultMarkupPercent: 15,
  defaultFlightMarkupPercent: 15,
  defaultMarket: "US",
  defaultCurrency: "USD",
  cacheTtlMs: 60_000,
} as ReturnType<typeof agencyConfig>;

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

const flight = (price: number): FlightResult =>
  ({
    id: `f-${price}`,
    provider: "fake",
    price,
    priceUsd: price,
    currency: "USD",
    outbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
  }) as unknown as FlightResult;

/**
 * Provider falso que se comporta como un fetch real: cada búsqueda queda en
 * vuelo hasta que la abortan (rechaza) o hasta que el test la resuelve.
 */
function hangingProvider(id: string) {
  const calls: Array<{ params: FlightSearchParams; ctx?: SearchContext; resolve: (r: FlightResult[]) => void }> = [];
  const provider: FlightProvider = {
    id,
    label: id,
    bookable: true,
    capabilities: { priceCalendar: true, nativeMatrix: false, reservableSearch: true },
    search(p, ctx) {
      return new Promise<FlightResult[]>((resolve, reject) => {
        if (ctx?.signal?.aborted) return reject(new Error("aborted"));
        calls.push({ params: p, ctx, resolve });
        ctx?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  } as FlightProvider;
  return { provider, calls };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

let uid = 0;
/** Id único por test: el cache de búsquedas es por proceso y por id de provider. */
const freshId = () => `fake-abort-${Date.now()}-${uid++}`;

beforeEach(() => resetMetrics());

describe("aggregateSearcher", () => {
  it("abortar corta la búsqueda en vuelo y no cuenta como falla del proveedor", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const searcher = aggregateSearcher([provider], { bookableTtlMs: 1000, referenceTtlMs: 1000 });
    const ac = new AbortController();

    const pending = searcher.search(params, { signal: ac.signal, requestId: "r1" });
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].ctx?.requestId).toBe("r1");
    expect(calls[0].ctx?.signal?.aborted).toBe(false);

    ac.abort();
    await expect(pending).rejects.toBeDefined();
    expect(calls[0].ctx?.signal?.aborted).toBe(true);
    // El breaker no se entera: cancelar grillas no puede abrir el circuito.
    expect(providerMetric(provider.id).calls).toBe(0);
  });

  it("con el signal ya abortado no llama a ningún proveedor", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const searcher = aggregateSearcher([provider], { bookableTtlMs: 1000, referenceTtlMs: 1000 });
    const ac = new AbortController();
    ac.abort();
    await expect(searcher.search(params, { signal: ac.signal })).rejects.toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it("el timeout del agregador ahora aborta el signal del proveedor (no solo deja de esperar)", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const searcher = aggregateSearcher([provider], {
      bookableTtlMs: 1000,
      referenceTtlMs: 1000,
      bookableTimeoutMs: 20,
    });
    const out = await searcher.search(params);
    expect(out).toEqual([]);
    expect(calls[0].ctx?.signal?.aborted).toBe(true);
  });

  it("runMultiSearch cancelado rechaza en vez de devolver un resultado parcial", async () => {
    const { provider } = hangingProvider(freshId());
    const searcher = aggregateSearcher([provider], { bookableTtlMs: 1000, referenceTtlMs: 1000 });
    const ac = new AbortController();
    const pending = runMultiSearch(
      searcher,
      { ...params, origins: ["EZE"], destinations: ["MIA"], flexOutDays: 0, flexReturnDays: 0 },
      10,
      { signal: ac.signal },
    );
    await tick();
    ac.abort();
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
  });
});

describe("runMonthDiscovery (grilla mes × noches)", () => {
  it("abortar una grilla en curso cancela todas las búsquedas y no emite más llamadas", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const ac = new AbortController();
    const cells: unknown[] = [];

    const pending = runMonthDiscovery(
      params,
      { startDate: "2030-01-10", windowDays: 5, nightsMin: 7, nightsMax: 8, cap: 6 },
      [provider],
      agency,
      undefined,
      { onCell: (c) => cells.push(c) },
      { signal: ac.signal, requestId: "grid-1" },
    );
    await tick();
    const started = calls.length;
    expect(started).toBe(6); // el fan-out capeado

    // Una búsqueda vuelve; el resto sigue en vuelo cuando el usuario cancela.
    calls[0].resolve([flight(900)]);
    await tick();
    ac.abort();

    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    // Las que seguían en vuelo quedaron cortadas (la que ya había vuelto, no).
    expect(calls.slice(1).every((c) => c.ctx?.signal?.aborted)).toBe(true);
    await tick();
    expect(calls.length).toBe(started);
  });

  it("con el signal ya abortado no dispara ni una búsqueda", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const ac = new AbortController();
    ac.abort();
    await expect(
      runMonthDiscovery(
        params,
        { startDate: "2030-01-10", windowDays: 5, nightsMin: 7, nightsMax: 8 },
        [provider],
        agency,
        undefined,
        undefined,
        { signal: ac.signal },
      ),
    ).rejects.toMatchObject({ code: "aborted" });
    expect(calls).toHaveLength(0);
  });

  it("sin ctx se comporta como antes", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const pending = runMonthDiscovery(
      params,
      { startDate: "2030-01-10", windowDays: 2, nightsMin: 7, nightsMax: 7, cap: 2 },
      [provider],
      agency,
    );
    await tick();
    calls.forEach((c, i) => c.resolve([flight(800 + i)]));
    const { grid } = await pending;
    expect(grid.cells.filter((c) => c.price !== null)).toHaveLength(2);
  });
});

describe("verifyTopK", () => {
  it("al abortar no emite celdas 'sin vuelos' por las búsquedas canceladas", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const grid = assembleDiscoveryGrid("2030-01-10", 7, ["2030-01-10", "2030-01-11", "2030-01-12"], [7], [
      { departureDate: "2030-01-10", nights: 7, price: 500, currency: "USD", priceUsd: 500 },
      { departureDate: "2030-01-11", nights: 7, price: 510, currency: "USD", priceUsd: 510 },
      { departureDate: "2030-01-12", nights: 7, price: 520, currency: "USD", priceUsd: 520 },
    ]);
    const ac = new AbortController();
    const emitted: Array<{ priceSellable: number | null }> = [];

    const pending = verifyTopK(provider, grid, params, provider.id, 3, (c) => emitted.push(c), {
      signal: ac.signal,
    });
    await tick();
    expect(calls).toHaveLength(3);
    calls[0].resolve([flight(640)]);
    await tick();
    ac.abort();

    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    expect(emitted).toHaveLength(1);
    expect(emitted[0].priceSellable).toBe(640);
  });
});

describe("research (bot de vuelos)", () => {
  const intent: QuoteIntent = {
    route: { origins: ["EZE"], destinations: ["MAD", "BCN"] },
    dateWindow: { start: "2030-01-10", windowDays: 10 },
    nightsRange: { min: 7, max: 8 },
    passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
  };

  it("abortar durante la primera movida detiene las movidas pendientes", async () => {
    const { provider, calls } = hangingProvider(freshId());
    const ac = new AbortController();
    const steps: unknown[] = [];

    const pending = runResearchWithDirector(
      intent,
      [provider],
      agency,
      { perMoveMs: 5_000, ctx: { signal: ac.signal, requestId: "research-1" } },
      { onStep: (s) => steps.push(s) },
    );
    await tick();
    const started = calls.length;
    expect(started).toBeGreaterThan(0);
    // Todas las búsquedas en vuelo son de la primera movida (un solo destino).
    expect(new Set(calls.map((c) => c.params.destination)).size).toBe(1);

    ac.abort();
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    await tick();
    expect(calls.length).toBe(started); // la segunda movida (BCN) nunca arrancó
    expect(calls.every((c) => c.ctx?.signal?.aborted)).toBe(true);
    expect(steps).toHaveLength(0);
  });
});
