import { describe, expect, it } from "vitest";
import {
  flightItineraryKey,
  flightKey,
  isSameItinerary,
  isSameProduct,
  itineraryKey,
  normalizeCarrier,
  normalizeFlightNumber,
  offerKey,
  productKey,
} from "./identity";
import type { FlightLeg, FlightResult } from "./types";

describe("identity — normalizadores", () => {
  it("normalizeCarrier limpia y pasa a mayúsculas", () => {
    expect(normalizeCarrier("aa ")).toBe("AA");
    expect(normalizeCarrier("ib-")).toBe("IB");
    expect(normalizeCarrier("")).toBe("XX");
  });

  it("normalizeFlightNumber quita letras repetidas y ceros a la izquierda", () => {
    expect(normalizeFlightNumber("0915")).toBe("915");
    expect(normalizeFlightNumber("AA0915")).toBe("915");
    expect(normalizeFlightNumber(915)).toBe("915");
    expect(normalizeFlightNumber("0001")).toBe("1");
    expect(normalizeFlightNumber(null)).toBe("0");
  });
});

describe("identity — 4 capas", () => {
  // Mismo vuelo AA 915 EZE -> MIA el 2026-11-10T22:10:00
  const outboundLegIgnav: FlightLeg = {
    durationMinutes: 510,
    stops: 0,
    carrier: "AA",
    segments: [
      {
        from: "EZE",
        to: "MIA",
        carrier: "AA",
        flightNumber: "915",
        departsAt: "2026-11-10T22:10:00.000Z",
        arrivesAt: "2026-11-11T06:40:00.000Z",
        durationMinutes: 510,
      },
    ],
  };

  const outboundLegItamx: FlightLeg = {
    durationMinutes: 510,
    stops: 0,
    carrier: "aa",
    segments: [
      {
        from: "EZE",
        to: "MIA",
        carrier: "aa",
        flightNumber: "AA0915",
        departsAt: "2026-11-10T22:10:00",
        arrivesAt: "2026-11-11T06:40:00",
        durationMinutes: 510,
      },
    ],
  };

  const outboundLegGflights: FlightLeg = {
    durationMinutes: 510,
    stops: 0,
    carrier: "AA",
    segments: [
      {
        from: "EZE",
        to: "MIA",
        carrier: "AA",
        flightNumber: "915",
        departsAt: "2026-11-10T22:10",
        arrivesAt: "2026-11-11T06:40",
        durationMinutes: 510,
      },
    ],
  };

  const ignavFlight: FlightResult = {
    id: "ignav-1",
    provider: "ignav",
    bookable: true,
    ignavId: "ig-123",
    price: 1200,
    currency: "USD",
    cabinClass: "economy",
    outbound: outboundLegIgnav,
    inbound: null,
    bookingUrl: "https://ignav.com",
    bags: { carryOn: 1, checked: 1 },
  };

  const itamxFlight: FlightResult = {
    id: "itamx-sol-99",
    provider: "itamx",
    bookable: false,
    ignavId: "",
    providerRef: "sol-99",
    price: 1150,
    currency: "USD",
    cabinClass: "economy",
    outbound: outboundLegItamx,
    inbound: null,
    bookingUrl: "",
    bags: { carryOn: 1, checked: 1 },
  };

  const gflightsFlight: FlightResult = {
    id: "gflights-tok-55",
    provider: "gflights",
    bookable: false,
    ignavId: "",
    providerRef: "tok-55",
    price: 1180,
    currency: "USD",
    cabinClass: "economy",
    outbound: outboundLegGflights,
    inbound: null,
    bookingUrl: "",
    bags: { carryOn: 1, checked: 1 },
  };

  it("el mismo vuelo de 3 providers produce el MISMO itineraryKey", () => {
    const keyIgnav = flightItineraryKey(ignavFlight);
    const keyItamx = flightItineraryKey(itamxFlight);
    const keyGflights = flightItineraryKey(gflightsFlight);

    expect(keyIgnav).toBe(keyItamx);
    expect(keyItamx).toBe(keyGflights);
    expect(isSameItinerary(ignavFlight, itamxFlight)).toBe(true);
    expect(isSameItinerary(itamxFlight, gflightsFlight)).toBe(true);
  });

  it("mismo producto si comparten cabina y equipaje", () => {
    expect(isSameProduct(ignavFlight, itamxFlight)).toBe(true);
  });

  it("distinto productKey si cambia la franquicia de equipaje", () => {
    const noBagsFlight: FlightResult = {
      ...ignavFlight,
      bags: { carryOn: 0, checked: 0 },
    };
    expect(isSameProduct(ignavFlight, noBagsFlight)).toBe(false);
  });

  it("offerKey distingue proveedores y mercados para el mismo vuelo", () => {
    const offerIgnav = offerKey(ignavFlight, "AR");
    const offerItamx = offerKey(itamxFlight, "US");
    const offerGflights = offerKey(gflightsFlight, "ES");

    expect(offerIgnav).not.toBe(offerItamx);
    expect(offerItamx).not.toBe(offerGflights);
    expect(offerIgnav).toContain("mkt:AR");
    expect(offerItamx).toContain("mkt:US");
    expect(offerGflights).toContain("mkt:ES");
  });

  it("vuelos con distinto horario o número tienen distinto itineraryKey", () => {
    const differentFlight: FlightResult = {
      ...ignavFlight,
      outbound: {
        ...outboundLegIgnav,
        segments: [
          {
            ...outboundLegIgnav.segments[0],
            flightNumber: "916", // diferente número
          },
        ],
      },
    };
    expect(isSameItinerary(ignavFlight, differentFlight)).toBe(false);
  });
});
