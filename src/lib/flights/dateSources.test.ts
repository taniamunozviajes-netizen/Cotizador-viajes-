import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cachedSearcher, runSourceCascade } from "./dateSources";
import { resetMetrics } from "./metrics";
import { clearPersistentCache } from "@/lib/persistentCache";
import type { SourceAttempt } from "./dateSearchOrchestrator";
import type { FlightProvider, FlightSearchParams } from "./types";

// cachedSearcher usa el cache PERSISTENTE (memoria + disco): hay que limpiar ambos
// antes y después para que el test sea hermético entre corridas.
beforeEach(() => {
  clearPersistentCache();
});
afterEach(() => {
  resetMetrics();
  clearPersistentCache();
});

const PARAMS: FlightSearchParams = {
  origin: "EZE",
  destination: "MAD",
  departureDate: "2026-10-05",
  returnDate: "2026-10-15",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: null,
  market: "AR",
  currency: "USD",
};

/** Intento que devuelve `value` (o lanza si es Error), y cuenta invocaciones. */
function attempt(id: string, value: number | Error, calls: { n: number }): SourceAttempt<number> {
  return {
    id,
    run: async () => {
      calls.n++;
      if (value instanceof Error) throw value;
      return value;
    },
    hasData: (v) => v > 0,
  };
}

describe("runSourceCascade", () => {
  it("devuelve el primer resultado con datos y NO llama a las fuentes siguientes", async () => {
    const c1 = { n: 0 };
    const c2 = { n: 0 };
    const result = await runSourceCascade([
      attempt("gflights", 42, c1),
      attempt("itamx", 99, c2),
    ]);
    expect(result).toBe(42);
    expect(c1.n).toBe(1);
    expect(c2.n).toBe(0); // corta en el primer no-null
  });

  it("cae a la siguiente fuente cuando la anterior viene vacía o falla", async () => {
    const c1 = { n: 0 };
    const c2 = { n: 0 };
    const c3 = { n: 0 };
    const result = await runSourceCascade([
      attempt("gflights", new Error("walled"), c1), // falla → null
      attempt("itamx", 0, c2), // vacío (hasData false) → null
      attempt("ignav", 7, c3), // trae datos
    ]);
    expect(result).toBe(7);
    expect(c1.n).toBe(1);
    expect(c2.n).toBe(1);
    expect(c3.n).toBe(1);
  });

  it("devuelve null si ninguna fuente trae datos", async () => {
    const result = await runSourceCascade([
      attempt("gflights", 0, { n: 0 }),
      attempt("itamx", 0, { n: 0 }),
    ]);
    expect(result).toBeNull();
  });

  it("devuelve null con una cascada vacía", async () => {
    expect(await runSourceCascade([])).toBeNull();
  });
});

describe("cachedSearcher", () => {
  it("cachea por providerId + búsqueda: una sola llamada al provider para los mismos params", async () => {
    const search = vi.fn(async (_p: FlightSearchParams) => []);
    const provider = { id: "ignav", search } as unknown as FlightProvider;
    const searcher = cachedSearcher(provider, 60_000);

    await searcher.search(PARAMS);
    await searcher.search(PARAMS);

    expect(search).toHaveBeenCalledTimes(1); // segunda vez sale del cache
  });

  it("no colisiona entre providers distintos con los mismos params", async () => {
    const searchA = vi.fn(async (_p: FlightSearchParams) => []);
    const searchB = vi.fn(async (_p: FlightSearchParams) => []);
    const a = { id: "ignav", search: searchA } as unknown as FlightProvider;
    const b = { id: "liteapi", search: searchB } as unknown as FlightProvider;

    await cachedSearcher(a, 60_000).search(PARAMS);
    await cachedSearcher(b, 60_000).search(PARAMS);

    expect(searchA).toHaveBeenCalledTimes(1);
    expect(searchB).toHaveBeenCalledTimes(1);
  });

  it("garantiza que los resultados pasen por withAnnotations (Fix H3)", async () => {
    const rawFlight = {
      id: "raw-1",
      provider: "ignav",
      bookable: true,
      price: 900,
      currency: "USD",
      outbound: { carrier: "IB", durationMinutes: 600, stops: 0, segments: [] },
      inbound: null,
      bookingUrl: "",
    };
    const provider = {
      id: "ignav",
      bookable: true,
      search: vi.fn(async () => [rawFlight]),
    } as unknown as FlightProvider;

    const results = await cachedSearcher(provider, 60_000).search(PARAMS);
    expect(results).toHaveLength(1);
    expect(results[0].provenance).toBeDefined();
    expect(results[0].provenance?.market).toBe("AR");
    expect(results[0].provenance?.usd.amount).toBe(900);
    expect(results[0].confidence).toBe("confirmed");
  });
});
