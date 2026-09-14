import { describe, expect, it, vi } from "vitest";
import { centeredPairs, fanoutMatrix } from "./matrixFanout";
import type { FlightSearcher } from "./cheapest";
import type { FlightResult, FlightSearchParams } from "./types";

describe("centeredPairs", () => {
  const out = ["2099-09-09", "2099-09-10", "2099-09-11"];
  const ret = ["2099-09-15", "2099-09-16", "2099-09-17"];

  it("omite pares inválidos (vuelta ≤ ida)", () => {
    const pairs = centeredPairs(["2099-09-10"], ["2099-09-10", "2099-09-11"], "2099-09-10", "2099-09-11", 99);
    expect(pairs).toEqual([{ outboundDate: "2099-09-10", returnDate: "2099-09-11" }]);
  });

  it("ordena por cercanía a las fechas base (el par base primero)", () => {
    const pairs = centeredPairs(out, ret, "2099-09-10", "2099-09-16", 99);
    expect(pairs[0]).toEqual({ outboundDate: "2099-09-10", returnDate: "2099-09-16" });
  });

  it("capea a `cap` conservando los más cercanos", () => {
    const pairs = centeredPairs(out, ret, "2099-09-10", "2099-09-16", 3);
    expect(pairs).toHaveLength(3);
    // el par base siempre entra
    expect(pairs).toContainEqual({ outboundDate: "2099-09-10", returnDate: "2099-09-16" });
  });
});

/** FlightResult mínimo para el fake searcher. */
function fakeResult(price: number): FlightResult {
  return {
    id: `r-${price}`,
    provider: "ignav",
    bookable: true,
    ignavId: `ig-${price}`,
    price,
    currency: "USD",
    outbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
    inbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
    bookingUrl: "",
  };
}

const baseParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2099-09-10",
  returnDate: "2099-09-16",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

describe("fanoutMatrix", () => {
  it("arma la grilla buscando cada par y toma el más barato por par", async () => {
    // Precio determinista por par: depende de las fechas → asegura variación.
    const search = vi.fn(async (p: FlightSearchParams) => {
      const n = Number(p.departureDate.slice(-2)) + Number((p.returnDate ?? "").slice(-2));
      return [fakeResult(n * 10), fakeResult(n * 10 + 5)];
    });
    const searcher: FlightSearcher = { search };

    const m = await fanoutMatrix(searcher, baseParams, 1, 1, 99);

    // ventana 3×3, pares válidos (vuelta > ida) → 9 celdas con precio
    const priced = m.cells.filter((c) => c.price !== null);
    expect(priced.length).toBeGreaterThan(0);
    // toma el más barato de las 2 opciones por par
    const anyCell = priced[0];
    expect(anyCell.price! % 10).toBe(0); // el *10, no el *10+5
    expect(m.cheapest).not.toBeNull();
    expect(m.currency).toBe("USD");
  });

  it("respeta el tope de pares (no busca de más)", async () => {
    const search = vi.fn(async () => [fakeResult(500)]);
    const searcher: FlightSearcher = { search };
    await fanoutMatrix(searcher, baseParams, 3, 3, 5);
    expect(search).toHaveBeenCalledTimes(5);
  });

  it("tolera pares que fallan (no rompe la grilla)", async () => {
    const search = vi.fn(async (p: FlightSearchParams) => {
      if (p.departureDate === "2099-09-10") throw new Error("boom");
      return [fakeResult(400)];
    });
    const searcher: FlightSearcher = { search };
    const m = await fanoutMatrix(searcher, baseParams, 1, 1, 99);
    // hubo al menos una celda con precio pese a los fallos
    expect(m.cells.some((c) => c.price !== null)).toBe(true);
  });
});
