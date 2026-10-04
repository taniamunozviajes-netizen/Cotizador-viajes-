import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import { createLogger } from "@/lib/log";
import { ignavClient } from "./client";
import { providerMetric, resetMetrics } from "./metrics";
import { isCallerAbort, linkAbort, throwIfAborted, withCallLog } from "./searchContext";
import type { FlightProvider, FlightResult, FlightSearchParams, SearchContext } from "./types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-12-10",
  returnDate: "2026-12-20",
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

function capture() {
  const lines: string[] = [];
  const logger = createLogger({ level: "debug", sink: (l) => lines.push(l) });
  return { logger, parsed: () => lines.map((l) => JSON.parse(l)) };
}

function provider(search: FlightProvider["search"]): FlightProvider {
  return {
    id: "fake",
    label: "Fake",
    bookable: true,
    capabilities: { priceCalendar: false, nativeMatrix: false, reservableSearch: true },
    search,
  } as FlightProvider;
}

/** fetch falso que queda colgado hasta que abortan su signal (como un fetch real). */
function hangingFetch() {
  const calls: Array<{ signal?: AbortSignal }> = [];
  const fn = vi.fn((_url: string, init?: RequestInit) => {
    calls.push({ signal: init?.signal ?? undefined });
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted", "AbortError")),
      );
    });
  });
  return { fn, calls };
}

describe("helpers de cancelación", () => {
  it("throwIfAborted lanza un ApiError 'aborted' solo si el signal está abortado", () => {
    const ac = new AbortController();
    expect(() => throwIfAborted(ac.signal)).not.toThrow();
    expect(() => throwIfAborted(undefined)).not.toThrow();
    ac.abort();
    expect(() => throwIfAborted(ac.signal)).toThrow(ApiError);
  });

  it("isCallerAbort distingue cancelación de falla", () => {
    const ac = new AbortController();
    expect(isCallerAbort(new ApiError("network_error", "x"), ac.signal)).toBe(false);
    expect(isCallerAbort(new ApiError("aborted", "x"))).toBe(true);
    ac.abort();
    expect(isCallerAbort(new Error("cualquiera"), ac.signal)).toBe(true);
  });

  it("linkAbort propaga el aborto del llamador al controller del provider y limpia", () => {
    const caller = new AbortController();
    const own = new AbortController();
    const unlink = linkAbort(own, caller.signal);
    expect(own.signal.aborted).toBe(false);
    caller.abort();
    expect(own.signal.aborted).toBe(true);
    unlink();

    // Tras unlink, un aborto posterior no toca al controller.
    const caller2 = new AbortController();
    const own2 = new AbortController();
    linkAbort(own2, caller2.signal)();
    caller2.abort();
    expect(own2.signal.aborted).toBe(false);
  });
});

describe("withCallLog", () => {
  it("deja una línea provider.call por búsqueda con requestId, status y ms", async () => {
    const { logger, parsed } = capture();
    const p = withCallLog(provider(async () => [{} as FlightResult, {} as FlightResult]), logger);
    await p.search(params, { requestId: "req-1" });
    expect(parsed()[0]).toMatchObject({
      event: "provider.call",
      level: "info",
      requestId: "req-1",
      provider: "fake",
      op: "search",
      status: "ok",
      count: 2,
      route: "EZE-MIA",
      date: "2026-12-10",
      returnDate: "2026-12-20",
    });
    expect(typeof parsed()[0].ms).toBe("number");
  });

  it("vacío = status empty; pasa el ctx al provider", async () => {
    const { logger, parsed } = capture();
    let seen: SearchContext | undefined;
    const p = withCallLog(
      provider(async (_p, ctx) => {
        seen = ctx;
        return [];
      }),
      logger,
    );
    const ctx = { requestId: "req-2", signal: new AbortController().signal };
    await p.search(params, ctx);
    expect(seen).toBe(ctx);
    expect(parsed()[0]).toMatchObject({ status: "empty", count: 0 });
  });

  it("una cancelación del llamador se registra como aborted (info), no como error", async () => {
    const { logger, parsed } = capture();
    const ac = new AbortController();
    const p = withCallLog(
      provider(
        (_p, ctx) =>
          new Promise<FlightResult[]>((_res, rej) =>
            ctx?.signal?.addEventListener("abort", () => rej(new ApiError("network_error", "caído"))),
          ),
      ),
      logger,
    );
    const pending = p.search(params, { requestId: "req-3", signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toBeInstanceOf(ApiError);
    expect(parsed()[0]).toMatchObject({ status: "aborted", level: "info", requestId: "req-3" });
    expect(parsed()[0].error).toBeUndefined();
  });

  it("clasifica timeout, rate limit y error, y propaga el error", async () => {
    const { logger, parsed } = capture();
    const boom = (err: unknown) => withCallLog(provider(async () => { throw err; }), logger);
    await expect(boom(new ApiError("timeout", "t")).search(params)).rejects.toThrow();
    await expect(boom(new ApiError("rate_limit", "r")).search(params)).rejects.toThrow();
    await expect(boom(new Error("x")).search(params)).rejects.toThrow();
    expect(parsed().map((l) => l.status)).toEqual(["timeout", "rate_limited", "error"]);
    expect(parsed().every((l) => l.level === "warn")).toBe(true);
  });
});

describe("Ignav respeta el signal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("abortar cancela el fetch en vuelo y rechaza como 'aborted'", async () => {
    vi.stubEnv("IGNAV_USE_MOCK", "false");
    vi.stubEnv("IGNAV_API_KEY", "test-key");
    const { fn, calls } = hangingFetch();
    vi.stubGlobal("fetch", fn);

    const ac = new AbortController();
    const pending = ignavClient.search(params, { signal: ac.signal });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(calls[0].signal?.aborted).toBe(false);

    ac.abort();
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    // El signal que recibió el fetch (el del timeout, encadenado al del llamador) quedó abortado.
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it("con el signal ya abortado no llega a llamar a la red", async () => {
    vi.stubEnv("IGNAV_USE_MOCK", "false");
    vi.stubEnv("IGNAV_API_KEY", "test-key");
    const { fn } = hangingFetch();
    vi.stubGlobal("fetch", fn);

    const ac = new AbortController();
    ac.abort();
    await expect(ignavClient.search(params, { signal: ac.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("sin signal, una falla de red sigue siendo network_error", async () => {
    vi.stubEnv("IGNAV_USE_MOCK", "false");
    vi.stubEnv("IGNAV_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("fetch failed"))));
    await expect(ignavClient.search(params)).rejects.toMatchObject({ code: "network_error" });
  });
});

describe("withCallLog — cuenta requests reales para el gasto estimado", () => {
  it("cada search real suma uno, falle o no; no toca el breaker", async () => {
    resetMetrics("fake");
    const { logger } = capture();
    const ok = withCallLog(provider(async () => []), logger);
    const bad = withCallLog(provider(async () => { throw new Error("x"); }), logger);
    await ok.search(params);
    await ok.search(params);
    await expect(bad.search(params)).rejects.toThrow();
    const m = providerMetric("fake");
    expect(m.realCalls).toBe(3);
    expect(m.calls).toBe(0); // el breaker/semáforo lo siguen alimentando el agregador y el orquestador
    expect(m.circuitOpen).toBe(false);
  });
});
