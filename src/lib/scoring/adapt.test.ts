import { describe, expect, it } from "vitest";
import { candidateFromFlight, candidateFromStructure, candidatesFromFlights } from "./adapt";
import type { FlightResult } from "@/lib/flights/types";
import type { TripStructure } from "@/lib/flights/tripStructure";

function flight(overrides: Partial<FlightResult> = {}): FlightResult {
  return {
    id: "f1",
    provider: "ignav",
    bookable: true,
    ignavId: "ig1",
    price: 600,
    currency: "USD",
    priceUsd: 600,
    confidence: "confirmed",
    outbound: { carrier: "AA", durationMinutes: 400, stops: 1, segments: [] },
    inbound: { carrier: "AA", durationMinutes: 380, stops: 0, segments: [] },
    bookingUrl: "",
    ...overrides,
  };
}

describe("candidateFromFlight", () => {
  it("toma priceUsd y la señal de vuelo (escalas ida+vuelta, duración total)", () => {
    const c = candidateFromFlight(flight());
    expect(c?.priceUsd).toBe(600);
    expect(c?.stops).toBe(1);
    expect(c?.durationMinutes).toBe(780);
    expect(c?.confidence).toBe("confirmed");
    expect(c?.hasCheckedBag).toBe(false);
  });

  it("puebla hasCheckedBag si r.bags.checked > 0", () => {
    const c = candidateFromFlight(flight({ bags: { checked: 1 } }));
    expect(c?.hasCheckedBag).toBe(true);
  });

  it("cae a price cuando la moneda es USD y no hay priceUsd", () => {
    const c = candidateFromFlight(flight({ priceUsd: undefined }));
    expect(c?.priceUsd).toBe(600);
  });

  it("devuelve null si no hay precio comparable en USD", () => {
    const c = candidateFromFlight(flight({ priceUsd: null, currency: "ARS" }));
    expect(c).toBeNull();
  });

  it("paquete: suma vuelo + hotel en USD y trae estrellas", () => {
    const c = candidateFromFlight(flight(), { stars: 4, priceUsd: 300 });
    expect(c?.priceUsd).toBe(900);
    expect(c?.hotelStars).toBe(4);
    expect(c?.hotelPriceUsd).toBe(300);
  });
});

describe("candidatesFromFlights", () => {
  it("descarta los no comparables (sin USD)", () => {
    const cs = candidatesFromFlights([
      flight({ id: "ok" }),
      flight({ id: "bad", priceUsd: null, currency: "ARS" }),
    ]);
    expect(cs.map((c) => c.id)).toEqual(["ok"]);
  });
});

describe("candidateFromStructure", () => {
  it("puebla hasCheckedBag desde s.conditions.bags", () => {
    const s: TripStructure = {
      id: "struct-1",
      kind: "round-trip",
      legs: [{ role: "outbound", offer: flight({ priceUsd: 500 }), priceUsd: 500, verified: true }],
      totalUsd: 500,
      conditions: {
        bags: { checked: 1, carryOn: 1 },
        selfTransfer: false,
        tickets: 1,
        carriers: ["AA"],
      },
      risks: [],
      sellable: true,
      savingUsd: null,
    };
    const c = candidateFromStructure(s);
    expect(c?.hasCheckedBag).toBe(true);

    const sSin: TripStructure = {
      ...s,
      conditions: { ...s.conditions, bags: { checked: 0, carryOn: 1 } },
    };
    expect(candidateFromStructure(sSin)?.hasCheckedBag).toBe(false);
  });
});
