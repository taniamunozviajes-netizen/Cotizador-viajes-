import { describe, expect, it } from "vitest";
import { alternativesFor, buildComparison } from "./comparison";
import type { DestinationRanking, ResearchChampion } from "./researchPool";
import type { ScoredCandidate } from "@/lib/scoring/types";

function scored(id: string, priceUsd: number, stops: number, durationMinutes: number): ScoredCandidate {
  return {
    candidate: { id, priceUsd, durationMinutes, stops, overnight: false, selfTransfer: false },
    subScores: {},
    overall: 0.5,
    deltaVsCheapestUsd: 0,
    premium: false,
  };
}

function champ(dest: string, flight: number, hotel: number | null, stars: number | null, stops: number, dur: number): ResearchChampion {
  return {
    destination: dest,
    scored: scored(`${dest}-1`, flight, stops, dur),
    display: { stops, durationMinutes: dur, departureDate: "2026-09-20", nights: 7 },
    hotel: hotel == null ? null : { hotelName: `Hotel ${dest}`, stars, priceUsd: hotel, currency: "USD", nights: 7 },
    totalUsd: hotel == null ? flight : flight + hotel,
  };
}

describe("buildComparison", () => {
  const champions = [
    champ("GRU", 1520, 1120, 4, 0, 535),
    champ("GIG", 1240, 970, 4, 0, 580),
    champ("SSA", 1390, 990, 5, 1, 730),
  ];

  it("ordena por total y calcula el delta contra el más barato", () => {
    const { rows } = buildComparison(champions);
    expect(rows.map((r) => r.destination)).toEqual(["GIG", "SSA", "GRU"]);
    expect(rows.map((r) => r.deltaUsd)).toEqual([0, 170, 430]);
    expect(rows[0].includesHotel).toBe(true);
  });

  it("marca un ganador por columna", () => {
    const { winners } = buildComparison(champions);
    expect(winners).toEqual({ total: "GIG", flight: "GIG", duration: "GRU", stops: "GIG", hotel: "SSA" });
  });

  it("sin variación en una columna no hay ganador; con un solo destino tampoco", () => {
    const flat = [champ("A", 100, null, null, 0, 300), champ("B", 120, null, null, 0, 300)];
    const { winners, rows } = buildComparison(flat);
    expect(winners.stops).toBeUndefined();
    expect(winners.duration).toBeUndefined();
    expect(winners.hotel).toBeUndefined();
    expect(winners.total).toBe("A");
    expect(rows[0].includesHotel).toBe(false);
    expect(buildComparison([champ("A", 100, null, null, 0, 300)]).winners).toEqual({});
  });
});

describe("alternativesFor", () => {
  it("devuelve el top sin la campeona", () => {
    const ranked = [scored("GIG-1", 1240, 0, 580), scored("GIG-2", 1310, 0, 575), scored("GIG-3", 1195, 1, 785)];
    ranked[1].deltaVsCheapestUsd = 115;
    const byDestination: DestinationRanking[] = [
      {
        destination: "GIG",
        ranking: {
          ranked,
          cheapest: null,
          cheapestWithBaggage: null,
          bestValue: null,
          bestSchedule: null,
          shortestLayover: null,
          bestOverall: ranked[0],
          consideredCount: 3,
          filteredOutCount: 0,
          baseCurrency: "USD",
        },
        display: { "GIG-2": { stops: 0, durationMinutes: 575, departureDate: "2026-09-21" } },
        bestOverallUsd: 1240,
      },
    ];
    const alts = alternativesFor("GIG", byDestination, "GIG-1");
    expect(alts.map((a) => a.id)).toEqual(["GIG-2", "GIG-3"]);
    expect(alts[0]).toMatchObject({ flightUsd: 1310, deltaUsd: 115, display: { departureDate: "2026-09-21" } });
    expect(alternativesFor("XXX", byDestination, undefined)).toEqual([]);
  });
});
