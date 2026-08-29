import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  availableAirlines,
  defaultFilterState,
  filterAndSortFlights,
  minutesOfDay,
} from "./filter";
import type { FlightLeg, FlightResult } from "./types";

function leg(carrier: string, stops: number, dep: string, dur: number): FlightLeg {
  const segments = [
    { from: "EZE", to: "MIA", departsAt: dep, arrivesAt: dep, carrier },
  ];
  return { carrier, durationMinutes: dur, stops, segments };
}

function result(id: string, price: number, carrier: string, stops: number, dep: string, dur: number): FlightResult {
  return {
    id,
    provider: "ignav",
    bookable: true,
    ignavId: id,
    price,
    currency: "USD",
    outbound: leg(carrier, stops, dep, dur),
    inbound: null,
    bookingUrl: "",
  };
}

const results: FlightResult[] = [
  result("a", 500, "LATAM", 0, "2026-09-10T10:00:00", 600),
  result("b", 300, "Copa", 1, "2026-09-10T08:00:00", 800),
  result("c", 700, "LATAM", 2, "2026-09-10T06:00:00", 500),
];

describe("availableAirlines", () => {
  it("lista aerolíneas únicas ordenadas", () => {
    expect(availableAirlines(results)).toEqual(["Copa", "LATAM"]);
  });
});

describe("filterAndSortFlights", () => {
  it("ordena por precio ascendente por default", () => {
    const out = filterAndSortFlights(results, defaultFilterState);
    expect(out.map((r) => r.id)).toEqual(["b", "a", "c"]);
  });

  it("filtra por escalas máximas", () => {
    const out = filterAndSortFlights(results, { ...defaultFilterState, maxStops: 0 });
    expect(out.map((r) => r.id)).toEqual(["a"]);
  });

  it("filtra por aerolínea", () => {
    const out = filterAndSortFlights(results, { ...defaultFilterState, airlines: ["LATAM"] });
    expect(out.map((r) => r.id).sort()).toEqual(["a", "c"]);
  });

  it("filtra por precio máximo", () => {
    const out = filterAndSortFlights(results, { ...defaultFilterState, maxPrice: 500 });
    expect(out.map((r) => r.id).sort()).toEqual(["a", "b"]);
  });

  it("ordena por duración", () => {
    const out = filterAndSortFlights(results, { ...defaultFilterState, sortBy: "duration" });
    expect(out.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("ordena por hora de salida", () => {
    const out = filterAndSortFlights(results, { ...defaultFilterState, sortBy: "departure" });
    expect(out.map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("respeta sortOrder desc", () => {
    const out = filterAndSortFlights(results, { ...defaultFilterState, sortOrder: "desc" });
    expect(out.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });
});

describe("minutesOfDay", () => {
  it("convierte la hora local a minutos desde medianoche", () => {
    expect(minutesOfDay("2026-09-10T08:30:00")).toBe(510);
    expect(minutesOfDay("2026-09-10T00:00:00")).toBe(0);
    expect(minutesOfDay("")).toBeNull();
    expect(minutesOfDay("2026-09-10")).toBeNull();
  });
});

describe("filtros profesionales", () => {
  it("filtra por franja horaria de salida", () => {
    // a=10:00 (mañana), b=08:00 (mañana), c=06:00 (mañana justo). early=00-06 excl.
    const early = filterAndSortFlights(results, {
      ...defaultFilterState,
      departureSlots: ["early"],
    });
    expect(early.map((r) => r.id)).toEqual([]); // 06:00 ya es 'morning' (>=360)
    const morning = filterAndSortFlights(results, {
      ...defaultFilterState,
      departureSlots: ["morning"],
    });
    expect(morning.map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("filtra por duración total máxima", () => {
    // a=600, b=800, c=500
    const out = filterAndSortFlights(results, {
      ...defaultFilterState,
      maxDurationMinutes: 600,
    });
    expect(out.map((r) => r.id).sort()).toEqual(["a", "c"]);
  });

  it("excluye autoconexión, exige equipaje y filtra reservables", () => {
    const rich: FlightResult[] = [
      {
        ...result("x", 400, "LATAM", 0, "2026-09-10T09:00:00", 500),
        requiresSelfTransfer: true,
        bags: { carryOn: 1, checked: 0 },
      },
      {
        ...result("y", 450, "Copa", 0, "2026-09-10T09:00:00", 500),
        bags: { carryOn: 1, checked: 1 },
      },
      {
        ...result("z", 350, "Gol", 0, "2026-09-10T09:00:00", 500),
        bookable: false,
        provider: "gflights",
      },
    ];
    expect(
      filterAndSortFlights(rich, { ...defaultFilterState, noSelfTransfer: true }).map((r) => r.id).sort(),
    ).toEqual(["y", "z"]);
    expect(
      filterAndSortFlights(rich, { ...defaultFilterState, requireCheckedBag: true }).map((r) => r.id),
    ).toEqual(["y"]);
    expect(
      filterAndSortFlights(rich, { ...defaultFilterState, bookableOnly: true }).map((r) => r.id).sort(),
    ).toEqual(["x", "y"]);
  });
});

describe("activeFilterCount", () => {
  it("cuenta cero con el estado por defecto", () => {
    expect(activeFilterCount(defaultFilterState)).toBe(0);
  });
  it("cuenta cada filtro activo", () => {
    expect(
      activeFilterCount({
        ...defaultFilterState,
        maxStops: 1,
        maxPrice: 500,
        airlines: ["LATAM"],
        departureSlots: ["morning"],
        bookableOnly: true,
      }),
    ).toBe(5);
  });
});
