import { describe, expect, it } from "vitest";
import { makeFlight } from "./fixtures";
import { formFromDisplay, pickDisplayResults, recommendedPicks } from "./workspaceView";
import { optionRow, type Ranking } from "./presentation";
import { rowFromResult } from "./state";

describe("workspaceView", () => {
  it("pickDisplayResults: hasta el tope, con los más baratos y los de escala más corta", () => {
    const cheap = Array.from({ length: 400 }, (_, i) =>
      makeFlight({ date: "2027-01-10", origin: "TUC", destination: "AEP", priceUsd: 100 + i, flightNumber: `1${i}`, via: ["COR"], layovers: [600] }),
    );
    const direct = makeFlight({ date: "2027-01-10", origin: "TUC", destination: "AEP", priceUsd: 900, flightNumber: "999" });
    const out = pickDisplayResults([...cheap, direct], 50);
    expect(out.length).toBe(50);
    expect(out[0].priceUsd).toBe(100);
    // El directo (escala 0) entra aunque sea caro.
    expect(out.some((f) => f.id === direct.id)).toBe(true);
    expect(pickDisplayResults(cheap.slice(0, 3), 50).length).toBe(3);
  });

  it("formFromDisplay: grilla → calendario modo mes; vuelos por días → solo ida con las fechas", () => {
    const grid = formFromDisplay({
      kind: "grid",
      searchId: "s1",
      tool: "explore_dates",
      params: { origin: "EZE", destination: "MAD", startDate: "2027-03-01", windowDays: 20, nightsMin: 7, nightsMax: 10, adults: 2 },
      grid: {},
    });
    expect(grid).toMatchObject({ mode: "calendar", calMode: "month", roundTrip: true, origin: "EZE", destination: "MAD", departureDate: "2027-03-01", windowDays: 20, nightsMin: 7, adults: 2 });
    const days = formFromDisplay({
      kind: "flights",
      searchId: "s2",
      tool: "search_flights",
      params: { origins: ["TUC"], destinations: ["AEP", "EZE"], departureDate: "2027-01-01", departureDates: ["2027-01-01", "2027-01-02"] },
      results: [],
      total: 0,
    });
    expect(days).toMatchObject({ mode: "search", roundTrip: false, origin: "TUC", destination: "AEP, EZE", departureDates: ["2027-01-01", "2027-01-02"] });
  });

  it("recommendedPicks: la mejor de cada ranking, sin repetir, hasta 3", () => {
    const f = (n: number) => optionRow(rowFromResult(makeFlight({ date: "2027-01-10", origin: "TUC", destination: "AEP", priceUsd: 100 + n, flightNumber: `5${n}` }), "s1"), "");
    const [a, b, c, d] = [f(1), f(2), f(3), f(4)];
    const rankings: Ranking[] = [
      { key: "cheapest", title: "Más barato", rows: [a, b] },
      { key: "shortestLayover", title: "Escalas más cortas", rows: [a, c, d] },
    ];
    const picks = recommendedPicks(rankings);
    expect(picks.map((p) => p.row.id)).toEqual([a.id, b.id, c.id]);
    expect(picks[0].label).toBe("Más barato · Escalas más cortas");
    expect(recommendedPicks(rankings, [a.id]).map((p) => p.row.id)).toEqual([b.id, c.id, d.id]);
  });
});
