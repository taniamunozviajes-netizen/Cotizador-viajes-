import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildGoogleFlightsUrl, gflightsProvider, mapGflightsItems } from "./gflights";
import { searchApiProvider } from "./searchapi";
import { withReferenceFallback } from "./registry";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-09-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

// Contrato limpio que devuelve el sidecar de gflights (envuelve `fli`).
const cleanShape = {
  itineraries: [
    {
      price: 798.5,
      currency: "USD",
      cabinClass: "economy",
      ref: "gf-sol-1",
      outbound: {
        carrier: "AA",
        durationMinutes: 545,
        segments: [
          {
            from: "EZE",
            to: "MIA",
            departsAt: "2026-09-10T22:10:00",
            arrivesAt: "2026-09-11T06:45:00",
            carrier: "AA",
            operatingCarrier: "American Airlines",
            flightNumber: "908",
            aircraft: "Boeing 777",
            durationMinutes: 545,
          },
        ],
      },
      inbound: null,
    },
    {
      // fallback a nombres crudos (displayTotal/total, snake_case)
      displayTotal: 615,
      outbound: {
        segments: [
          { origin: "EZE", destination: "PTY", departure: "2026-09-10T09:00:00", arrival: "2026-09-10T13:00:00", airline: "CM" },
          { origin: "PTY", destination: "MIA", departure: "2026-09-10T15:00:00", arrival: "2026-09-10T18:00:00", airline: "CM" },
        ],
      },
    },
  ],
};

describe("mapGflightsItems", () => {
  it("normaliza el contrato del sidecar, marca referencia y ordena por precio", () => {
    const results = mapGflightsItems(cleanShape, params);
    expect(results).toHaveLength(2);

    // ordenado asc: 615 primero
    const cheapest = results[0];
    expect(cheapest.price).toBe(615);
    expect(cheapest.provider).toBe("gflights");
    expect(cheapest.bookable).toBe(false);
    expect(cheapest.ignavId).toBe("");
    expect(cheapest.outbound.stops).toBe(1); // 2 segmentos
    expect(cheapest.outbound.segments[0].to).toBe("PTY");

    const other = results[1];
    expect(other.price).toBe(798.5);
    expect(other.providerRef).toBe("gf-sol-1");
    expect(other.outbound.segments[0].flightNumber).toBe("908");
    expect(other.outbound.segments[0].aircraft).toBe("Boeing 777");
  });

  it("honra el `stops` a nivel de tramo (un segmento, N escalas) del sidecar", () => {
    const raw = {
      itineraries: [
        {
          price: 700,
          currency: "USD",
          ref: "s1",
          outbound: {
            carrier: "Copa",
            durationMinutes: 700,
            stops: 1, // 1 escala aunque venga un solo segmento
            segments: [
              { from: "EZE", to: "MIA", departsAt: "2026-09-10T09:00:00", arrivesAt: "2026-09-10T20:40:00", carrier: "CM" },
            ],
          },
          inbound: null,
        },
      ],
    };
    const [r] = mapGflightsItems(raw, params);
    expect(r.outbound.stops).toBe(1);
    expect(r.outbound.segments).toHaveLength(1);
  });

  it("usa bookingToken como providerRef y respeta el bookingUrl si viene", () => {
    const raw = {
      itineraries: [
        {
          price: 540,
          currency: "USD",
          bookingToken: "tok-abc",
          bookingUrl: "https://www.google.com/travel/flights/booking?tok=abc",
          outbound: {
            segments: [{ from: "EZE", to: "MIA", departsAt: "2026-09-10T10:00:00", arrivesAt: "2026-09-10T19:00:00", carrier: "LA" }],
          },
          inbound: null,
        },
      ],
    };
    const [r] = mapGflightsItems(raw, params);
    expect(r.providerRef).toBe("tok-abc");
    expect(r.bookingUrl).toBe("https://www.google.com/travel/flights/booking?tok=abc");
  });

  it("si no viene bookingUrl, genera un deep link a Google Flights", () => {
    const raw = {
      itineraries: [
        {
          price: 500,
          currency: "USD",
          outbound: {
            segments: [{ from: "EZE", to: "MIA", departsAt: "2026-09-10T10:00:00", arrivesAt: "2026-09-10T19:00:00", carrier: "LA" }],
          },
          inbound: null,
        },
      ],
    };
    const [r] = mapGflightsItems(raw, params);
    expect(r.bookingUrl).toContain("https://www.google.com/travel/flights?q=");
    expect(decodeURIComponent(r.bookingUrl)).toContain("EZE");
    expect(decodeURIComponent(r.bookingUrl)).toContain("MIA");
  });

  it("buildGoogleFlightsUrl arma one-way y round-trip", () => {
    const ow = decodeURIComponent(buildGoogleFlightsUrl(params));
    expect(ow).toContain("Flights from EZE to MIA on 2026-09-10");
    expect(ow).not.toContain("returning");

    const rt = decodeURIComponent(buildGoogleFlightsUrl({ ...params, returnDate: "2026-09-20" }));
    expect(rt).toContain("returning 2026-09-20");
  });

  it("bloqueo de Google informado por el sidecar = falla reintentable, no lista vacía", () => {
    let err: unknown;
    try {
      mapGflightsItems({ itineraries: [], error: "Google no devolvio resultados", blocked: true }, params);
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: "blocked", providerId: "gflights", retryable: true });
    expect(() => mapGflightsItems({ itineraries: [], error: "boom" }, params)).toThrowError(/boom/);
  });

  it("descarta itinerarios sin precio o sin segmentos y tolera formas vacías", () => {
    const raw = {
      itineraries: [
        { price: 0, outbound: { segments: [{ from: "EZE", to: "MIA" }] } },
        { price: 300, outbound: { segments: [] } },
      ],
    };
    expect(mapGflightsItems(raw, params)).toHaveLength(0);
    expect(mapGflightsItems({}, params)).toEqual([]);
    expect(mapGflightsItems(null, params)).toEqual([]);
  });
});

describe("gflightsProvider.getBookingLinks", () => {
  const prev = process.env.GFLIGHTS_USE_MOCK;
  afterEach(() => {
    process.env.GFLIGHTS_USE_MOCK = prev;
  });

  it("en mock devuelve [] (no pega al sidecar)", async () => {
    process.env.GFLIGHTS_USE_MOCK = "true";
    const opts = await gflightsProvider.getBookingLinks!("tok-1", params);
    expect(opts).toEqual([]);
  });

  it("sin contexto de búsqueda devuelve [] aunque no sea mock", async () => {
    process.env.GFLIGHTS_USE_MOCK = "false";
    const opts = await gflightsProvider.getBookingLinks!("tok-1");
    expect(opts).toEqual([]);
  });
});

describe("gflightsProvider.search — hoja pura (muro anti-bot de fli)", () => {
  const env = { gf: process.env.GFLIGHTS_USE_MOCK };
  beforeEach(() => {
    process.env.GFLIGHTS_USE_MOCK = "false"; // fuerza el path que pega al sidecar
  });
  afterEach(() => {
    process.env.GFLIGHTS_USE_MOCK = env.gf;
    vi.restoreAllMocks();
  });

  it("si fli responde VACÍO (muro), devuelve [] sin encadenar fallback interno", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ itineraries: [] }), { status: 200 }),
    );
    const results = await gflightsProvider.search(params);
    expect(results).toEqual([]);
  });

  it("si el sidecar de fli falla, lanza (la orquestación decide el fallback)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(gflightsProvider.search(params)).rejects.toThrow();
  });
});

describe("withReferenceFallback — híbrido de Google Flights (gflights → SearchApi)", () => {
  const env = { gf: process.env.GFLIGHTS_USE_MOCK, sa: process.env.SEARCHAPI_USE_MOCK };
  beforeEach(() => {
    process.env.GFLIGHTS_USE_MOCK = "false"; // primario pega al sidecar (lo mockeamos vacío)
    process.env.SEARCHAPI_USE_MOCK = "true"; // fallback usable vía mock
  });
  afterEach(() => {
    process.env.GFLIGHTS_USE_MOCK = env.gf;
    process.env.SEARCHAPI_USE_MOCK = env.sa;
    vi.restoreAllMocks();
  });

  it("si gflights viene vacío (muro), cae a SearchApi", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ itineraries: [] }), { status: 200 }),
    );
    const hybrid = withReferenceFallback(gflightsProvider, searchApiProvider);
    const results = await hybrid.search(params);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.provider === "searchapi")).toBe(true);
    // conserva la identidad del primario
    expect(hybrid.id).toBe("gflights");
  });

  it("si gflights trae resultados, NO llama al fallback", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ itineraries: [{ price: 500, currency: "USD", outbound: { segments: [{ from: "EZE", to: "MIA" }] } }] }),
        { status: 200 },
      ),
    );
    const hybrid = withReferenceFallback(gflightsProvider, searchApiProvider);
    const results = await hybrid.search(params);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.provider === "gflights")).toBe(true);
  });
});
