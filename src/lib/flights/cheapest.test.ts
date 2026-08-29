import { describe, expect, it, vi } from "vitest";
import {
  buildDateRange,
  findCheapestDates,
  shiftDate,
  type FlightSearcher,
} from "./cheapest";
import type { FlightResult, FlightSearchParams } from "./types";

function makeResult(price: number, date: string, id = "x"): FlightResult {
  return {
    id: `${id}-${date}`,
    provider: "ignav",
    bookable: true,
    ignavId: `${id}-${date}`,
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

describe("shiftDate", () => {
  it("suma y resta días sin corrimiento de zona horaria", () => {
    expect(shiftDate("2026-09-10", 3)).toBe("2026-09-13");
    expect(shiftDate("2026-09-10", -3)).toBe("2026-09-07");
    expect(shiftDate("2026-01-31", 1)).toBe("2026-02-01");
  });
});

describe("buildDateRange", () => {
  it("genera el rango completo ±N inclusive", () => {
    const range = buildDateRange("2026-09-10", 2);
    expect(range).toHaveLength(5);
    expect(range[0].departureDate).toBe("2026-09-08");
    expect(range[4].departureDate).toBe("2026-09-12");
  });
});

describe("findCheapestDates", () => {
  it("devuelve el ranking ordenado por precio ascendente", async () => {
    const prices: Record<string, number> = {
      "2026-09-08": 500,
      "2026-09-09": 300,
      "2026-09-10": 450,
      "2026-09-11": 250, // la más barata
      "2026-09-12": 600,
    };
    const client: FlightSearcher = {
      search: vi.fn(async (p) => [makeResult(prices[p.departureDate], p.departureDate)]),
    };

    const { ranking, failedDates } = await findCheapestDates(client, baseParams, 2);

    expect(failedDates).toHaveLength(0);
    expect(ranking).toHaveLength(5);
    expect(ranking[0].date).toBe("2026-09-11");
    expect(ranking[0].cheapestPrice).toBe(250);
    // orden ascendente
    const priceList = ranking.map((r) => r.cheapestPrice);
    expect(priceList).toEqual([...priceList].sort((a, b) => a - b));
  });

  it("dispara las búsquedas en paralelo", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const client: FlightSearcher = {
      search: vi.fn(async (p) => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 10));
        concurrent--;
        return [makeResult(400, p.departureDate)];
      }),
    };

    await findCheapestDates(client, baseParams, 2);
    // 5 fechas: si fuera secuencial maxConcurrent sería 1.
    expect(maxConcurrent).toBeGreaterThan(1);
  });

  it("tolera fechas que fallan sin romper el resto", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p) => {
        if (p.departureDate === "2026-09-10") throw new Error("boom");
        if (p.departureDate === "2026-09-11") return []; // sin resultados
        return [makeResult(400, p.departureDate)];
      }),
    };

    const { ranking, failedDates } = await findCheapestDates(client, baseParams, 2);

    expect(failedDates).toContain("2026-09-10");
    expect(failedDates).toContain("2026-09-11");
    expect(ranking).toHaveLength(3);
  });

  it("desplaza la fecha de vuelta manteniendo la duración en round-trip", async () => {
    const seen: Array<{ dep: string; ret?: string }> = [];
    const client: FlightSearcher = {
      search: vi.fn(async (p) => {
        seen.push({ dep: p.departureDate, ret: p.returnDate });
        return [makeResult(400, p.departureDate)];
      }),
    };

    await findCheapestDates(
      client,
      { ...baseParams, returnDate: "2026-09-17" },
      1,
    );

    // duración de 7 días debe mantenerse en cada combinación
    for (const s of seen) {
      const dep = Date.parse(`${s.dep}T00:00:00Z`);
      const ret = Date.parse(`${s.ret}T00:00:00Z`);
      expect((ret - dep) / (1000 * 60 * 60 * 24)).toBe(7);
    }
  });
});
