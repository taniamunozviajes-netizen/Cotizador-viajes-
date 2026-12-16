import { describe, expect, it } from "vitest";
import {
  enabledFlightProviders,
  flightProviderById,
  providersWith,
  resolveRequestedProviders,
  withReferenceFallback,
} from "./registry";
import type { FlightProvider, FlightSearchParams } from "../types";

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

describe("registry", () => {
  it("flightProviderById devuelve un proveedor decorado con anotaciones", () => {
    const ignav = flightProviderById("ignav");
    expect(ignav).toBeDefined();
    expect(ignav?.id).toBe("ignav");
    expect(ignav?.bookable).toBe(true);
    expect(ignav?.capabilities.verifyPrice).toBe(true);
  });

  it("flightProviderById devuelve kiwi configurado como referencia", () => {
    const kiwi = flightProviderById("kiwi");
    expect(kiwi).toBeDefined();
    expect(kiwi?.id).toBe("kiwi");
    expect(kiwi?.label).toBe("Kiwi MCP");
    expect(kiwi?.bookable).toBe(false);
  });

  it("flightProviderById devuelve undefined para id desconocido", () => {
    expect(flightProviderById("non-existent")).toBeUndefined();
  });

  it("enabledFlightProviders incluye al menos un proveedor habilitado", () => {
    const enabled = enabledFlightProviders();
    expect(enabled.length).toBeGreaterThan(0);
    expect(enabled.some((p) => p.id === "itamx")).toBe(true);
  });

  it("providersWith filtra y ordena por preferenceOrder", () => {
    const calendarProviders = providersWith("priceCalendar");
    expect(calendarProviders.length).toBeGreaterThan(0);
    expect(calendarProviders.every((p) => p.capabilities.priceCalendar)).toBe(true);

    // Verificar orden creciente de preferenceOrder
    for (let i = 1; i < calendarProviders.length; i++) {
      const prev = calendarProviders[i - 1].capabilities.preferenceOrder ?? 99;
      const curr = calendarProviders[i].capabilities.preferenceOrder ?? 99;
      expect(curr).toBeGreaterThanOrEqual(prev);
    }
  });

  it("withReferenceFallback recurre al fallback si el primario falla o viene vacío", async () => {
    const primaryFail: FlightProvider = {
      id: "primary-fail",
      label: "Primary",
      bookable: false,
      capabilities: {
        priceCalendar: false,
        nativeMatrix: false,
        reservableSearch: false,
        bookingLinks: false,
      },
      search: async () => {
        throw new Error("Primary failed");
      },
    };

    const fallbackSuccess: FlightProvider = {
      id: "fallback-ok",
      label: "Fallback",
      bookable: false,
      capabilities: {
        priceCalendar: false,
        nativeMatrix: false,
        reservableSearch: false,
        bookingLinks: false,
      },
      search: async () => [
        {
          id: "f-fb",
          provider: "fallback-ok",
          price: 900,
          currency: "USD",
          outbound: { carrier: "IB", durationMinutes: 700, stops: 0, segments: [] },
          inbound: null,
          bookable: false,
          ignavId: "",
          bookingUrl: "",
        },
      ],
    };

    const hybrid = withReferenceFallback(primaryFail, fallbackSuccess);
    const results = await hybrid.search(dummyParams);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("f-fb");
  });
});

describe("resolveRequestedProviders (P4: el body no fuerza fuentes apagadas)", () => {
  const p = (id: string, bookable = false) =>
    ({ id, label: id, bookable, capabilities: {}, search: async () => [] }) as unknown as FlightProvider;
  const enabled = [p("ignav", true), p("skiplagged"), p("travelpayouts")];

  it("sin pedido explícito corre todos los habilitados", () => {
    expect(resolveRequestedProviders(undefined, enabled).map((x) => x.id)).toEqual(["ignav", "skiplagged", "travelpayouts"]);
    expect(resolveRequestedProviders([], enabled)).toHaveLength(3);
  });

  it("con pedido explícito corre solo la intersección con los habilitados", () => {
    expect(resolveRequestedProviders(["ignav", "gflights"], enabled).map((x) => x.id)).toEqual(["ignav"]);
    expect(resolveRequestedProviders([" SKIPLAGGED "], enabled).map((x) => x.id)).toEqual(["skiplagged"]);
  });

  it("si lo pedido está todo apagado, no corre nada (no cae a 'todos': re-correría fuentes pagas)", () => {
    expect(resolveRequestedProviders(["gflights", "itamx"], enabled)).toEqual([]);
    expect(resolveRequestedProviders(["no-existe"], enabled)).toEqual([]);
  });
});
