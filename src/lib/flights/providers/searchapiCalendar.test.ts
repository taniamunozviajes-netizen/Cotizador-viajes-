import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSearchApiCalendarUrl,
  calendarChunks,
  mapSearchApiCalendar,
  searchApiDurationSweep,
} from "./searchapiCalendar";
import { gflightsGridWithPaidFallback } from "./registry";
import { resetMetrics } from "../metrics";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2030-03-10",
  adults: 2,
  children: 1,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: 1,
  market: "US",
  currency: "USD",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetMetrics();
});

describe("calendario pago de SearchApi", () => {
  it("parte la ventana en tramos de 7 días y respeta el tope de llamadas", () => {
    expect(calendarChunks("2030-03-10", 10, 6)).toEqual([
      ["2030-03-10", "2030-03-16"],
      ["2030-03-17", "2030-03-19"],
    ]);
    expect(calendarChunks("2030-03-10", 30, 2)).toHaveLength(2);
    expect(calendarChunks("2030-03-10", 30, 0)).toEqual([]);
  });

  it("arma el rango de vuelta que cubre todas las noches pedidas", () => {
    const url = new URL(buildSearchApiCalendarUrl(params, "2030-03-10", "2030-03-16", 7, 10, "https://x.test/s", "k"));
    const q = Object.fromEntries(url.searchParams);
    expect(q).toMatchObject({
      engine: "google_flights_calendar",
      flight_type: "round_trip",
      outbound_date_start: "2030-03-10",
      outbound_date_end: "2030-03-16",
      return_date_start: "2030-03-17",
      return_date_end: "2030-03-26",
      adults: "2",
      children: "1",
      stops: "one_stop_or_fewer",
      gl: "us",
    });
  });

  it("se queda con las noches pedidas y descarta 'sin vuelos'", () => {
    const rows = mapSearchApiCalendar(
      {
        calendar: [
          { departure: "2030-03-10", return: "2030-03-17", price: 700 },
          { departure: "2030-03-10", return: "2030-03-20", price: 650 }, // 10 noches: no pedida
          { departure: "2030-03-11", return: "2030-03-19", price: 720 },
          { departure: "2030-03-12", return: "2030-03-19", has_no_flights: true },
        ],
      },
      [7, 8],
      "USD",
    );
    expect(rows).toEqual([
      { departureDate: "2030-03-10", nights: 7, price: 700, currency: "USD", source: "searchapi" },
      { departureDate: "2030-03-11", nights: 8, price: 720, currency: "USD", source: "searchapi" },
    ]);
  });

  it("cupo agotado (429) en todas las llamadas: falla con rate_limit, no devuelve vacío", async () => {
    vi.stubEnv("SEARCHAPI_KEY", "k");
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "sin cupo" }, 429)));
    await expect(searchApiDurationSweep(params, "2030-03-10", 10, [7, 8])).rejects.toMatchObject({ code: "rate_limit" });
  });
});

describe("gflightsGridWithPaidFallback", () => {
  const axes = { startDate: "2030-03-10", windowDays: 7, nights: [7] };
  const isSidecar = (url: unknown) => String(url).includes("/price-graph");

  it("Google directo bloqueado → responde el respaldo pago, marcado como searchapi", async () => {
    vi.stubEnv("GFLIGHTS_USE_MOCK", "false");
    vi.stubEnv("SEARCHAPI_KEY", "k");
    const fetchMock = vi.fn(async (url: unknown) =>
      isSidecar(url)
        ? json({ days: [], error: "sin payload", blocked: true })
        : json({ calendar: [{ departure: "2030-03-10", return: "2030-03-17", price: 700 }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const rows = await gflightsGridWithPaidFallback(params, axes);
    expect(rows).toMatchObject([{ departureDate: "2030-03-10", nights: 7, price: 700, source: "searchapi" }]);
    expect(fetchMock).toHaveBeenCalledTimes(2); // 1 directo + 1 pago (7 días = 1 tramo)
  });

  it("Google directo responde → no se gasta el respaldo", async () => {
    vi.stubEnv("GFLIGHTS_USE_MOCK", "false");
    vi.stubEnv("SEARCHAPI_KEY", "k");
    const fetchMock = vi.fn(async () => json({ days: [{ date: "2030-03-10", price: 690, currency: "USD" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const rows = await gflightsGridWithPaidFallback(params, axes);
    expect(rows).toMatchObject([{ departureDate: "2030-03-10", price: 690 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("respaldo sin cupo → se informa la falla original de Google (bloqueado)", async () => {
    vi.stubEnv("GFLIGHTS_USE_MOCK", "false");
    vi.stubEnv("SEARCHAPI_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) =>
        isSidecar(url) ? json({ days: [], error: "sin payload", blocked: true }) : json({ error: "sin cupo" }, 429),
      ),
    );
    await expect(gflightsGridWithPaidFallback(params, axes)).rejects.toMatchObject({ code: "blocked" });
  });

  it("tope en 0 → el respaldo queda apagado", async () => {
    vi.stubEnv("GFLIGHTS_USE_MOCK", "false");
    vi.stubEnv("SEARCHAPI_KEY", "k");
    vi.stubEnv("SEARCHAPI_CALENDAR_MAX_CALLS", "0");
    const fetchMock = vi.fn(async () => json({ days: [], error: "sin payload", blocked: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(gflightsGridWithPaidFallback(params, axes)).rejects.toMatchObject({ code: "blocked" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
