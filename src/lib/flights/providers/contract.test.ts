/**
 * Suite de CONTRATO: lo mismo para todo proveedor de vuelos. Corre contra el
 * modo mock de cada uno (sin red). Un provider nuevo se suma a `PROVIDERS` y
 * tiene que pasar estas reglas tal cual.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withAnnotations } from "../annotate";
import { priceHistoryStore } from "../priceHistory";
import type { FlightProvider, FlightSearchParams } from "../types";
import { apifyGoogleFlightsProvider } from "./apify";
import { gflightsProvider } from "./gflights";
import { ignavProvider } from "./ignav";
import { itamxProvider } from "./itamx";
import { kiwiProvider } from "./kiwi";
import { liteApiFlightsProvider } from "./liteapi";
import { olaProvider } from "./ola";
import { searchApiProvider } from "./searchapi";
import { skiplaggedProvider } from "./skiplagged";
import { travelpayoutsProvider } from "./travelpayouts";
import { moduleFromProvider, providersWith, supports } from "./kit/module";
import { flightModules } from "./registry";

const MOCK_ENV = [
  "IGNAV_USE_MOCK",
  "ITAMX_USE_MOCK",
  "GFLIGHTS_USE_MOCK",
  "APIFY_USE_MOCK",
  "SEARCHAPI_USE_MOCK",
  "SKIPLAGGED_USE_MOCK",
  "TRAVELPAYOUTS_USE_MOCK",
  "KIWI_USE_MOCK",
  "LITEAPI_USE_MOCK",
  "LITEAPI_FLIGHTS_USE_MOCK",
  "OLA_USE_MOCK",
];

const PROVIDERS: FlightProvider[] = [
  ignavProvider,
  liteApiFlightsProvider,
  olaProvider,
  itamxProvider,
  gflightsProvider,
  searchApiProvider,
  apifyGoogleFlightsProvider,
  skiplaggedProvider,
  travelpayoutsProvider,
  kiwiProvider,
];

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2030-03-10",
  returnDate: "2030-03-18",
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

beforeEach(() => {
  for (const k of MOCK_ENV) vi.stubEnv(k, "true");
  // El contrato no debe escribir en el histórico ni tocar la red.
  vi.spyOn(priceHistoryStore, "recordFlights").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("el contrato corre en mock: no debe usar la red"))),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(PROVIDERS.map((p) => [p.id, p] as const))("contrato de proveedor: %s", (_id, provider) => {
  it("declara identidad y capacidades", () => {
    expect(provider.id).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(provider.label.length).toBeGreaterThan(0);
    expect(typeof provider.bookable).toBe("boolean");
    for (const cap of ["priceCalendar", "nativeMatrix", "reservableSearch", "bookingLinks"] as const) {
      expect(typeof provider.capabilities[cap]).toBe("boolean");
    }
    // Solo una fuente vendible puede declararse buscador reservable.
    if (provider.capabilities.reservableSearch) expect(provider.bookable).toBe(true);
  });

  it("search devuelve itinerarios bien formados", async () => {
    const results = await provider.search(params);
    expect(Array.isArray(results)).toBe(true);
    // el mock de cada fuente trae datos: si no, el resto del contrato pasaría en vacío
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.id).toBeTruthy();
      expect(r.provider).toBe(provider.id);
      expect(r.price).toBeGreaterThan(0);
      expect(r.currency).toMatch(/^[A-Z]{3}$/);
      expect(r.outbound.segments.length).toBeGreaterThan(0);
      expect(r.outbound.stops).toBe(Math.max(r.outbound.stops, 0));
      for (const leg of [r.outbound, r.inbound].filter(Boolean)) {
        for (const s of leg!.segments) {
          expect(s.from).toMatch(/^[A-Z]{3}$/);
          expect(s.to).toMatch(/^[A-Z]{3}$/);
        }
      }
      // La ida sale del origen pedido y llega al destino pedido.
      expect(r.outbound.segments[0].from).toBe(params.origin);
      expect(r.outbound.segments.at(-1)!.to).toBe(params.destination);
    }
    const prices = results.map((r) => r.price);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  it("los ids de una misma búsqueda no se repiten", async () => {
    const results = await provider.search(params);
    expect(new Set(results.map((r) => r.id)).size).toBe(results.length);
  });

  it("anotado, cada resultado declara procedencia y precio en USD", async () => {
    const results = await withAnnotations(provider).search(params);
    for (const r of results) {
      expect(r.provenance?.kind).toBe(provider.bookable ? "sellable" : "reference");
      expect(r.priceUsd).toBeGreaterThan(0);
    }
  });

  it("con el signal ya abortado rechaza como 'aborted' sin buscar", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(provider.search(params, { signal: ac.signal })).rejects.toMatchObject({ code: "aborted" });
  });

  it("se adapta a ProviderModule sin perder operaciones", async () => {
    const mod = moduleFromProvider(provider);
    expect(mod).toMatchObject({ id: provider.id, kind: "flight", bookable: provider.bookable });
    expect(supports(mod, "search")).toBe(true);
    expect(supports(mod, "bookingLinks")).toBe(typeof provider.getBookingLinks === "function");
    expect(await mod.ops.search(params)).toEqual(await provider.search(params));
  });
});

describe("ProviderModule — selección por operación", () => {
  it("providersWith filtra por operación y ordena por preferencia", () => {
    const a = moduleFromProvider({ ...itamxProvider, capabilities: { ...itamxProvider.capabilities, preferenceOrder: 5 } }, {
      durationGrid: async () => [],
    });
    const b = moduleFromProvider({ ...gflightsProvider, capabilities: { ...gflightsProvider.capabilities, preferenceOrder: 2 } }, {
      durationGrid: async () => [],
    });
    const c = moduleFromProvider(ignavProvider);
    expect(providersWith([a, b, c], "durationGrid").map((m) => m.id)).toEqual(["gflights", "itamx"]);
    expect(providersWith([a, b, c], "search")).toHaveLength(3);
    expect(providersWith([c], "priceCalendar")).toEqual([]);
  });

  it("el registro expone los habilitados como módulos, con sus operaciones de fecha", () => {
    vi.stubEnv("FLIGHTS_PROVIDERS", "ignav,itamx,gflights,travelpayouts,skiplagged");
    const mods = flightModules();
    const ops = (id: string) => mods.find((m) => m.id === id)!.ops;
    expect(mods.map((m) => m.id)).toEqual(["ignav", "itamx", "gflights", "travelpayouts", "skiplagged"]);
    expect(providersWith(mods, "durationGrid").map((m) => m.id).sort()).toEqual(["gflights", "itamx", "travelpayouts"]);
    expect(typeof ops("travelpayouts").durationGrid).toBe("function");
    expect(typeof ops("travelpayouts").priceCalendar).toBe("function");
    expect(ops("ignav").durationGrid).toBeUndefined();
    expect(typeof ops("ignav").bookingLinks).toBe("function");
  });
});
