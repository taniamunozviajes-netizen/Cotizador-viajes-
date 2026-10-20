import { describe, expect, it, vi } from "vitest";
import {
  buildSearchCombos,
  centeredOffsets,
  runMultiSearch,
  type MultiSearchParams,
} from "./multiSearch";
import type { FlightSearcher } from "./cheapest";
import type { FlightResult, FlightSearchParams } from "./types";

function makeResult(id: string, price: number, from: string, to: string, date: string): FlightResult {
  return {
    id,
    provider: "ignav",
    bookable: true,
    ignavId: id,
    price,
    currency: "USD",
    outbound: {
      carrier: "AA",
      durationMinutes: 480,
      stops: 0,
      segments: [{ from, to, departsAt: `${date}T08:00:00`, arrivesAt: `${date}T16:00:00`, carrier: "AA" }],
    },
    inbound: null,
    bookingUrl: "",
  };
}

const base: MultiSearchParams = {
  origins: ["EZE", "AEP"],
  destinations: ["MIA", "FLL"],
  departureDate: "2026-09-10",
  flexOutDays: 0,
  flexReturnDays: 0,
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

describe("centeredOffsets", () => {
  it("ordena por cercanía: 0, -1, +1, -2, +2", () => {
    expect(centeredOffsets(0)).toEqual([0]);
    expect(centeredOffsets(2)).toEqual([0, -1, 1, -2, 2]);
  });
});

describe("buildSearchCombos", () => {
  it("hace el producto cartesiano de aeropuertos", () => {
    const { combos, planned } = buildSearchCombos(base);
    // 2 orígenes × 2 destinos = 4
    expect(planned).toBe(4);
    expect(combos).toHaveLength(4);
    const routes = combos.map((c) => `${c.origin}-${c.destination}`).sort();
    expect(routes).toEqual(["AEP-FLL", "AEP-MIA", "EZE-FLL", "EZE-MIA"]);
  });

  it("multiplica por las fechas flexibles de ida y vuelta", () => {
    const { planned } = buildSearchCombos({
      ...base,
      returnDate: "2026-09-17",
      flexOutDays: 1, // 3 fechas ida
      flexReturnDays: 1, // 3 fechas vuelta
    });
    // 2 × 2 × 3 × 3 = 36
    expect(planned).toBe(36);
  });

  it("evita orígenes iguales al destino", () => {
    const { combos } = buildSearchCombos({ ...base, origins: ["MIA", "EZE"], destinations: ["MIA"] });
    expect(combos.every((c) => c.origin !== c.destination)).toBe(true);
    expect(combos).toHaveLength(1); // sólo EZE-MIA
  });

  it("aplica el tope de combinaciones", () => {
    const { combos, planned, capped } = buildSearchCombos(
      { ...base, flexOutDays: 3 },
      3,
    );
    expect(planned).toBeGreaterThan(3);
    expect(capped).toBe(true);
    expect(combos).toHaveLength(3);
  });
});

describe("runMultiSearch", () => {
  it("fusiona itinerarios de todas las combinaciones y ordena por precio", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p: FlightSearchParams) => {
        const price = p.origin === "EZE" ? 500 : 620;
        return [makeResult(`${p.origin}-${p.destination}`, price, p.origin, p.destination, p.departureDate)];
      }),
    };
    const { results, combosRun } = await runMultiSearch(client, base);
    expect(combosRun).toBe(4);
    expect(results).toHaveLength(4);
    expect(results[0].price).toBe(500); // ordenado asc
    expect(results.map((r) => r.price)).toEqual([500, 500, 620, 620]);
  });

  it("deduplica el MISMO itinerario (misma firma) conservando el más barato", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p: FlightSearchParams) => {
        // el mismo itinerario EZE-MIA aparece en dos combos con distinto precio;
        // se devuelve idéntico (misma ruta/horario) para que colisione la firma.
        const price = p.origin === "EZE" ? 400 : 900;
        return [makeResult("dup", price, "EZE", "MIA", base.departureDate)];
      }),
    };
    const { results } = await runMultiSearch(client, { ...base, destinations: ["MIA"] });
    expect(results).toHaveLength(1);
    expect(results[0].price).toBe(400);
  });

  it("NO fusiona itinerarios de proveedores distintos (reservable vs referencia)", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p: FlightSearchParams) => [
        makeResult("ignav-1", 500, p.origin, p.destination, p.departureDate),
        {
          ...makeResult("itamx-1", 470, p.origin, p.destination, p.departureDate),
          provider: "itamx",
          bookable: false,
        },
      ]),
    };
    const { results } = await runMultiSearch(client, {
      ...base,
      origins: ["EZE"],
      destinations: ["MIA"],
    });
    // mismo itinerario pero dos proveedores => se conservan ambos.
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.provider).sort()).toEqual(["ignav", "itamx"]);
  });

  it("tolera combinaciones que fallan", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p: FlightSearchParams) => {
        if (p.origin === "AEP") throw new Error("boom");
        return [makeResult(`${p.origin}-${p.destination}`, 500, p.origin, p.destination, p.departureDate)];
      }),
    };
    const { results, combosFailed } = await runMultiSearch(client, base);
    expect(combosFailed).toBe(2); // las 2 combos de AEP
    expect(results).toHaveLength(2); // las 2 de EZE
  });

  it("respeta maxCombosOverride (effectiveCap) cuando se pasa explícitamente", async () => {
    const client: FlightSearcher = {
      search: vi.fn(async (p: FlightSearchParams) => [
        makeResult(`${p.origin}-${p.destination}`, 500, p.origin, p.destination, p.departureDate),
      ]),
    };
    const { results, combosRun } = await runMultiSearch(client, base, 1);
    expect(combosRun).toBe(1);
    expect(results).toHaveLength(1);
  });
});

describe("buildSearchCombos — fechas explícitas (solo ida con ventana)", () => {
  it("una combinación por fecha y par de aeropuertos, en el orden de las fechas", () => {
    const { combos, planned } = buildSearchCombos({
      ...base,
      origins: ["TUC"],
      destinations: ["AEP", "EZE"],
      departureDates: ["2027-01-01", "2027-01-02", "2027-01-03"],
      flexOutDays: 3,
    });
    expect(planned).toBe(6);
    expect(combos.map((c) => `${c.departureDate}:${c.destination}`)).toEqual([
      "2027-01-01:AEP",
      "2027-01-01:EZE",
      "2027-01-02:AEP",
      "2027-01-02:EZE",
      "2027-01-03:AEP",
      "2027-01-03:EZE",
    ]);
    expect(combos.every((c) => c.returnDate === undefined)).toBe(true);
  });
});
