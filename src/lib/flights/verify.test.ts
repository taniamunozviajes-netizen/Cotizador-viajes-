import { describe, expect, it } from "vitest";
import { verifyFlightOffer } from "./verify";
import type { FlightResult } from "./types";

const dummyFlight: FlightResult = {
  id: "f-123",
  provider: "ignav",
  bookable: true,
  ignavId: "ig-123",
  price: 1000,
  currency: "USD",
  outbound: {
    durationMinutes: 540,
    stops: 0,
    carrier: "AA",
    segments: [
      {
        from: "EZE",
        to: "MIA",
        carrier: "AA",
        flightNumber: "900",
        departsAt: "2026-11-10T10:00:00Z",
        arrivesAt: "2026-11-10T19:00:00Z",
        durationMinutes: 540,
      },
    ],
  },
  inbound: null,
  bookingUrl: "",
};

const pax = { adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 };

describe("verifyFlightOffer", () => {
  it("retorna 'confirmed' cuando la oferta re-cotizada mantiene el mismo precio", async () => {
    const mockSearcher = async () => [dummyFlight];
    const outcome = await verifyFlightOffer({ offer: dummyFlight, pax }, mockSearcher);

    expect(outcome.status).toBe("confirmed");
    expect(outcome.previousUsd).toBe(1000);
    expect(outcome.currentUsd).toBe(1000);
    expect(outcome.deltaUsd).toBe(0);
    expect(outcome.offer).toBeDefined();
    expect(outcome.offer?.provenance?.verification?.status).toBe("confirmed");
  });

  it("retorna 'changed' cuando el precio cambia y reporta el deltaUsd", async () => {
    const changedFlight: FlightResult = {
      ...dummyFlight,
      price: 1150,
      priceUsd: 1150,
    };
    const mockSearcher = async () => [changedFlight];
    const outcome = await verifyFlightOffer({ offer: dummyFlight, pax }, mockSearcher);

    expect(outcome.status).toBe("changed");
    expect(outcome.previousUsd).toBe(1000);
    expect(outcome.currentUsd).toBe(1150);
    expect(outcome.deltaUsd).toBe(150);
    expect(outcome.offer?.provenance?.verification?.status).toBe("changed");
  });

  it("retorna 'gone' cuando el itinerario ya no aparece en los candidatos", async () => {
    const mockSearcher = async () => [];
    const outcome = await verifyFlightOffer({ offer: dummyFlight, pax }, mockSearcher);

    expect(outcome.status).toBe("gone");
    expect(outcome.currentUsd).toBeNull();
    expect(outcome.offer).toBeNull();
  });

  it("retorna 'unverifiable' si el proveedor no tiene capability de verificación", async () => {
    const itamxOffer: FlightResult = {
      ...dummyFlight,
      provider: "itamx",
      bookable: false,
    };
    const outcome = await verifyFlightOffer({ offer: itamxOffer, pax });

    expect(outcome.status).toBe("unverifiable");
    expect(outcome.reason).toBe("no-verify-capability");
    expect(outcome.offer).toBeNull();
  });
});
