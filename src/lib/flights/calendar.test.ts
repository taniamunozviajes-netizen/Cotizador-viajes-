import { describe, expect, it, vi } from "vitest";
import { buildForwardDates, findFlightCalendar, mergeCalendars } from "./calendar";
import type { FlightSearcher } from "./cheapest";
import type { FlightResult, FlightSearchParams } from "./types";

function makeResult(price: number, date: string): FlightResult {
  return {
    id: `x-${date}`,
    provider: "ignav",
    bookable: true,
    ignavId: `x-${date}`,
    price,
    currency: "USD",
    outbound: {
      carrier: "American Airlines",
      durationMinutes: 480,
      stops: 0,
      segments: [
        { from: "EZE", to: "MIA", departsAt: `${date}T08:00:00`, arrivesAt: `${date}T16:00:00`, carrier: "AA" },
      ],
    },
    inbound: null,
    bookingUrl: "",
  };
}

const baseParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-09-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "AR",
  currency: "USD",
};

describe("buildForwardDates", () => {
  it("genera N fechas consecutivas desde la base inclusive", () => {
    const dates = buildForwardDates("2026-09-10", 3);
    expect(dates).toEqual(["2026-09-10", "2026-09-11", "2026-09-12"]);
  });

  it("cruza fin de mes correctamente", () => {
    const dates = buildForwardDates("2026-09-29", 3);
    expect(dates).toEqual(["2026-09-29", "2026-09-30", "2026-10-01"]);
  });
});

describe("findFlightCalendar", () => {
  it("devuelve las celdas en ORDEN DE FECHA y marca la más barata", async () => {
    const prices: Record<string, number> = {
      "2026-09-10": 500,
      "2026-09-11": 300,
      "2026-09-12": 250, // más barata
      "2026-09-13": 400,
      "2026-09-14": 600,
    };
    const client: FlightSearcher = {
      search: vi.fn(async (p) => [makeResult(prices[p.departureDate], p.departureDate)]),
    };

    const cal = await findFlightCalendar(client, baseParams, 5);
    expect(cal.days.map((d) => d.date)).toEqual([
      "2026-09-10",
      "2026-09-11",
      "2026-09-12",
      "2026-09-13",
      "2026-09-14",
    ]);
    expect(cal.cheapestDate).toBe("2026-09-12");
    expect(cal.cheapestPrice).toBe(250);
  });

  it("marca como vacíos los días que fallan o no tienen resultados, sin romper", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p) => {
        if (p.departureDate === "2026-09-11") throw new Error("boom");
        if (p.departureDate === "2026-09-12") return [];
        return [makeResult(400, p.departureDate)];
      }),
    };

    const cal = await findFlightCalendar(client, baseParams, 4);
    expect(cal.days).toHaveLength(4);
    const empties = cal.days.filter((d) => d.empty).map((d) => d.date);
    expect(empties).toEqual(["2026-09-11", "2026-09-12"]);
    expect(cal.days[0].price).toBe(400);
  });

  it("desplaza la vuelta manteniendo la duración en round-trip", async () => {
    const seen: Array<{ dep: string; ret?: string }> = [];
    const client: FlightSearcher = {
      search: vi.fn(async (p) => {
        seen.push({ dep: p.departureDate, ret: p.returnDate });
        return [makeResult(400, p.departureDate)];
      }),
    };

    await findFlightCalendar(client, { ...baseParams, returnDate: "2026-09-17" }, 3);
    for (const s of seen) {
      const dep = Date.parse(`${s.dep}T00:00:00Z`);
      const ret = Date.parse(`${s.ret}T00:00:00Z`);
      expect((ret - dep) / (1000 * 60 * 60 * 24)).toBe(7);
    }
  });
});

describe("mergeCalendars (ITA + Google)", () => {
  it("cada día con el precio más bajo en USD y el de cada fuente; ninguno es reservable", () => {
    const cal = (prices: Array<number | null>, currency = "USD") => ({
      days: prices.map((price, offset) => ({ date: `2030-01-0${offset + 1}`, offset, price, currency: price === null ? null : currency, result: null, empty: price === null })),
      cheapestDate: null,
      cheapestPrice: null,
      currency,
      baseDate: "2030-01-01",
    });
    const out = mergeCalendars(
      [
        { id: "gflights", cal: cal([100, 90, null]) },
        { id: "itamx", cal: cal([1000, 950, 80000], "ARS") },
      ],
      "2030-01-01",
      3,
      (p, c) => (c === "ARS" ? p / 1000 : p),
    );
    expect(out.days.map((d) => [d.price, d.source, d.references])).toEqual([
      [1, "itamx", { gflights: 100, itamx: 1 }],
      [0.95, "itamx", { gflights: 90, itamx: 0.95 }],
      [80, "itamx", { itamx: 80 }],
    ]);
    expect(out.cheapestDate).toBe("2030-01-02");
    expect(out.source).toBe("gflights+itamx");
  });
});
