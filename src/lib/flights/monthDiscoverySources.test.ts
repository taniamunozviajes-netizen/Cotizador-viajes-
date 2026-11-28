/**
 * Motor único de fechas: la fuente de exploración es elegible y ordenable, y el
 * motor la pide por operación (`durationGrid`), no por nombre de proveedor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheClear } from "@/lib/cache";
import type { agencyConfig } from "@/lib/config";
import { explorationSources } from "@/lib/config";
import { sellableUsdOf } from "./discovery";
import { resetMetrics } from "./metrics";
import { runMonthDiscovery } from "./monthDiscovery";
import { priceHistoryStore } from "./priceHistory";
import { applyFlightPricing } from "./pricing";
import { gflightsProvider } from "./providers/gflights";
import { itamxProvider } from "./providers/itamx";
import type { FlightProvider, FlightResult, FlightSearchParams } from "./types";

vi.mock("@/lib/persistentCache", async () => {
  const { cached } = await import("@/lib/cache");
  return { cachedPersistent: cached };
});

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
  departureDate: "2030-03-10",
  returnDate: "2030-03-17",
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
const axes = { startDate: "2030-03-10", windowDays: 3, nightsMin: 7, nightsMax: 8 };

/** Reservable falso: neto 1000 + 15 % de margen = 1150 vendible. */
function reservable(calls: { n: number }): FlightProvider {
  return {
    id: "fakepay",
    label: "Fake",
    bookable: true,
    capabilities: { priceCalendar: true, nativeMatrix: false, reservableSearch: true, bookingLinks: false },
    async search(p) {
      calls.n++;
      const raw = {
        id: `r-${p.departureDate}-${p.returnDate}`,
        provider: "fakepay",
        price: 1000,
        currency: "USD",
        outbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
      } as unknown as FlightResult;
      return applyFlightPricing([raw], true, 15);
    },
  };
}

beforeEach(() => {
  cacheClear();
  resetMetrics();
  vi.stubEnv("GFLIGHTS_USE_MOCK", "true");
  vi.stubEnv("ITAMX_USE_MOCK", "true");
  vi.spyOn(priceHistoryStore, "recordFlights").mockImplementation(() => {});
  vi.spyOn(priceHistoryStore, "recordReferenceRows").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("explorationSources (config)", () => {
  it("default: ITA Matrix, Google Flights, Travelpayouts (sin ignav)", () => {
    vi.stubEnv("EXPLORATION_SOURCES", "");
    expect(explorationSources()).toEqual(["itamx", "gflights", "travelpayouts"]);
  });

  it("respeta el orden del entorno e ignora ids desconocidos y repetidos", () => {
    vi.stubEnv("EXPLORATION_SOURCES", "itamx, skiplagged, ITAMX, gflights");
    expect(explorationSources()).toEqual(["itamx", "gflights"]);
  });

  it("una lista sin ids válidos cae al default", () => {
    vi.stubEnv("EXPLORATION_SOURCES", "skiplagged,otra");
    expect(explorationSources()).toEqual(["itamx", "gflights", "travelpayouts"]);
  });
});

describe("runMonthDiscovery — fuente elegible y en orden", () => {
  const calls = { n: 0 };
  const providers = () => [reservable(calls), gflightsProvider, itamxProvider];
  beforeEach(() => {
    calls.n = 0;
  });

  it("las dos fuentes aportan, en el orden configurado, y verifica con el reservable", async () => {
    const a = await runMonthDiscovery(params, { ...axes, sources: ["gflights", "itamx"] }, providers(), agency);
    expect(a.source).toBe("gflights+itamx+fakepay");
    cacheClear();
    const b = await runMonthDiscovery(params, { ...axes, sources: ["itamx", "gflights"] }, providers(), agency);
    expect(b.source).toBe("itamx+gflights+fakepay");
  });

  it("una grilla de exploración es base 'reference' y sus celdas verificadas llevan el vendible aparte", async () => {
    const { grid } = await runMonthDiscovery(params, { ...axes, sources: ["gflights"] }, providers(), agency);
    expect(grid.priceBasis).toBe("reference");
    const verified = grid.cells.filter((c) => c.priceSellable != null);
    expect(verified.length).toBeGreaterThan(0);
    for (const c of verified) {
      expect(c.priceKind).toBe("reference");
      expect(sellableUsdOf(c)).toBe(1150);
      expect(c.verifiedAt).toBeTruthy();
    }
  });

  it("solo referencia (copiloto): sin ITA ni Google con precios no cae al fan-out pago; topK 0 no verifica", async () => {
    const out = await runMonthDiscovery(params, { ...axes, sources: ["gflights", "itamx"], referenceOnly: true }, [reservable(calls)], agency);
    expect(out.source).toBe("none");
    expect(out.grid.cells.every((c) => c.price === null)).toBe(true);
    expect(calls.n).toBe(0);
    const onlyIta = [reservable(calls), itamxProvider];
    const noVerify = await runMonthDiscovery(params, { ...axes, sources: ["gflights", "itamx"], referenceOnly: true }, onlyIta, agency, 0);
    expect(noVerify.source).toBe("itamx");
    expect(calls.n).toBe(0);
  });

  it("saltea una fuente apagada (no está entre los providers habilitados)", async () => {
    const onlyIta = [reservable(calls), itamxProvider];
    const out = await runMonthDiscovery(params, { ...axes, sources: ["gflights", "itamx"] }, onlyIta, agency);
    expect(out.source).toBe("itamx+fakepay");
  });

  it("'ignav-net': una búsqueda por celda da la referencia (neto) Y el vendible, sin verificación extra", async () => {
    const out = await runMonthDiscovery(params, { ...axes, sources: ["ignav-net"] }, [reservable(calls)], agency);
    expect(out.source).toBe("fakepay-net");
    expect(out.grid.priceBasis).toBe("reference");
    const priced = out.grid.cells.filter((c) => c.price !== null);
    expect(priced).toHaveLength(6); // 3 salidas × 2 noches
    for (const c of priced) {
      expect(c.price).toBe(1000); // neto, sin margen
      expect(c.priceUsd).toBeCloseTo(1000, 5);
      expect(sellableUsdOf(c)).toBe(1150); // con margen, de la misma búsqueda
      expect(c.confidence).toBe("confirmed");
    }
    expect(calls.n).toBe(6); // una por celda: no hubo segunda ronda de verificación
    expect(out.grid.cheapest).toMatchObject({ price: 1000 });
    expect(out.grid.cheapestSellable).toMatchObject({ priceUsd: 1150 });
  });

  it("sin 'ignav-net' en la lista, el último recurso sigue siendo el fan-out vendible (como antes)", async () => {
    const out = await runMonthDiscovery(params, { ...axes, sources: ["gflights"] }, [reservable(calls)], agency);
    expect(out.source).toBe("fakepay");
    expect(out.grid.priceBasis).toBe("sellable");
    expect(out.grid.cells.filter((c) => c.price !== null).every((c) => c.price === 1150)).toBe(true);
  });

  it("el orden decide: 'ignav-net' antes que una fuente gratuita gana si trae precios", async () => {
    const out = await runMonthDiscovery(params, { ...axes, sources: ["ignav-net", "gflights"] }, providers(), agency);
    expect(out.source).toBe("fakepay-net");
  });

  it("si el fan-out neto viene vacío y hay otra fuente después, sigue con ella", async () => {
    const empty: FlightProvider = { ...reservable(calls), search: async () => [] };
    const out = await runMonthDiscovery(params, { ...axes, sources: ["ignav-net", "itamx"] }, [empty, itamxProvider], agency);
    expect(out.source).toBe("itamx+fakepay");
  });
});

describe("runMonthDiscovery — rastro de fuentes (una referencia caída se informa)", () => {
  const calls = { n: 0 };
  const providers = () => [reservable(calls), gflightsProvider, itamxProvider];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  it("sidecar de Google apagado: queda como falla 'sidecar_unreachable' y sigue con ITA", async () => {
    vi.stubEnv("GFLIGHTS_USE_MOCK", "false");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const out = await runMonthDiscovery(params, { ...axes, sources: ["gflights", "itamx"] }, providers(), agency);
    vi.unstubAllGlobals();
    expect(out.source).toBe("itamx+fakepay");
    expect(out.grid.attempts).toMatchObject([
      { id: "gflights", status: "failed", code: "sidecar_unreachable" },
      { id: "itamx", status: "ok", cells: 6 },
    ]);
    expect(out.grid.attempts?.[0].message).toBeTruthy();
  });

  it("Google bloqueado: el sidecar responde `blocked` y NO se lee como 'sin precios'", async () => {
    vi.stubEnv("GFLIGHTS_USE_MOCK", "false");
    vi.stubGlobal("fetch", vi.fn(async () => json({ days: [], error: "sin payload", blocked: true })));
    const out = await runMonthDiscovery(params, { ...axes, sources: ["gflights", "itamx"] }, providers(), agency);
    vi.unstubAllGlobals();
    expect(out.grid.attempts?.[0]).toMatchObject({ id: "gflights", status: "failed", code: "blocked" });
  });

  it("sidecar de ITA apagado: UNA llamada (no cae al loop viejo) y la grilla avisa de dónde salió", async () => {
    vi.stubEnv("ITAMX_USE_MOCK", "false");
    const fetchMock = vi.fn(async () => Promise.reject(new TypeError("fetch failed")));
    vi.stubGlobal("fetch", fetchMock);
    const out = await runMonthDiscovery(params, { ...axes, sources: ["itamx", "ignav-net"] }, [reservable(calls), itamxProvider], agency);
    vi.unstubAllGlobals();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.source).toBe("fakepay-net");
    expect(out.grid.attempts).toMatchObject([
      { id: "itamx", status: "failed", code: "sidecar_unreachable" },
      { id: "ignav-net", status: "ok", cells: 6 },
    ]);
  });
});

describe("runMonthDiscovery — varias referencias por celda", () => {
  const calls = { n: 0 };
  const providers = () => [reservable(calls), gflightsProvider, itamxProvider];

  it("consulta las referencias en paralelo: cada celda guarda el precio de las dos y la base es la MÁS BAJA", async () => {
    const { grid, source } = await runMonthDiscovery(params, { ...axes, sources: ["itamx", "gflights"] }, providers(), agency);
    expect(source).toBe("itamx+gflights+fakepay");
    const priced = grid.cells.filter((c) => c.price !== null);
    expect(priced).toHaveLength(6);
    for (const c of priced) {
      expect(Object.keys(c.references ?? {}).sort()).toEqual(["gflights", "itamx"]);
      expect(c.priceUsd).toBeCloseTo(Math.min(c.references!.itamx, c.references!.gflights), 5);
      expect(c.references![c.referenceSource!]).toBeCloseTo(c.priceUsd!, 5);
    }
    expect(grid.attempts).toMatchObject([
      { id: "itamx", status: "ok", cells: 6 },
      { id: "gflights", status: "ok", cells: 6 },
    ]);
  });

  it("anota el barrido en el histórico una sola vez (no en cada lectura del cache)", async () => {
    const spy = vi.spyOn(priceHistoryStore, "recordReferenceRows").mockImplementation(() => {});
    await runMonthDiscovery(params, { ...axes, sources: ["itamx"] }, providers(), agency);
    await runMonthDiscovery(params, { ...axes, sources: ["itamx"] }, providers(), agency);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toMatchObject({ origin: "EZE", destination: "MIA", provider: "itamx" });
  });
});
