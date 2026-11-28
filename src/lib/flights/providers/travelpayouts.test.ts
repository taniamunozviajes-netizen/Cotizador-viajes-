import { afterEach, describe, expect, it, vi } from "vitest";
import { travelpayoutsCalendar, travelpayoutsDurationSweep } from "./travelpayouts";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-10-13",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

function stubFetch(body: unknown, ok = true, status = 200) {
  vi.stubEnv("TRAVELPAYOUTS_TOKEN", "test-token");
  const fn = vi.fn(async () => ({ ok, status, json: async () => body })) as unknown as typeof fetch;
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("travelpayoutsCalendar", () => {
  it("mapea data{fecha->entry} a un FlightCalendarResult y marca el más barato", async () => {
    stubFetch({
      success: true,
      currency: "usd",
      data: {
        "2026-10-14": { price: 655, airline: "LA", transfers: 0, departure_at: "2026-10-14T13:10:00-03:00" },
        "2026-10-20": { price: 590, airline: "AA", transfers: 1 },
        "2026-10-25": { price: 720, airline: "CM", transfers: 1 },
      },
    });

    const result = await travelpayoutsCalendar(params, 30);
    const priced = result.days.filter((d) => d.price !== null);
    expect(priced).toHaveLength(3);
    expect(result.cheapestPrice).toBe(590);
    expect(result.cheapestDate).toBe("2026-10-20");
    expect(result.currency).toBe("USD");

    const cell = result.days.find((d) => d.date === "2026-10-14");
    expect(cell?.result?.provider).toBe("travelpayouts");
    expect(cell?.result?.outbound.stops).toBe(0);
    expect(cell?.result?.bookable).toBe(false);
  });

  it("días sin dato quedan empty y el resultado sin precios no tiene moneda", async () => {
    stubFetch({ success: true, currency: "usd", data: {} });
    const result = await travelpayoutsCalendar(params, 10);
    expect(result.days.every((d) => d.empty)).toBe(true);
    expect(result.cheapestPrice).toBeNull();
    expect(result.currency).toBeNull();
  });
});

describe("travelpayoutsDurationSweep", () => {
  it("proyecta las fechas con precio a todas las duraciones pedidas", async () => {
    stubFetch({
      success: true,
      currency: "usd",
      data: {
        "2026-10-14": { price: 655, airline: "LA", transfers: 0 },
        "2026-10-15": { price: 590, airline: "AA", transfers: 1 },
      },
    });

    const rows = await travelpayoutsDurationSweep(params, "2026-10-13", 5, [7, 8]);
    expect(rows).toHaveLength(4); // 2 días con precio × 2 duraciones
    expect(rows[0]).toMatchObject({
      departureDate: "2026-10-14",
      nights: 7,
      price: 655,
      source: "travelpayouts",
    });
    expect(rows[1]).toMatchObject({
      departureDate: "2026-10-14",
      nights: 8,
      price: 655,
      source: "travelpayouts",
    });
  });

  it("devuelve array vacío si noches o días es 0", async () => {
    const rows = await travelpayoutsDurationSweep(params, "2026-10-13", 0, [7]);
    expect(rows).toEqual([]);
  });
});
