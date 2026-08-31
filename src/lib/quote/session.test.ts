import { describe, expect, it } from "vitest";
import { initialQuoteSession, quoteReducer } from "./session";
import type { FlightResult, FlightLeg } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";

function leg(depDate: string): FlightLeg {
  return {
    carrier: "AA",
    durationMinutes: 600,
    stops: 0,
    segments: [
      { from: "EZE", to: "MAD", departsAt: `${depDate}T22:00`, arrivesAt: `${depDate}T23:30`, carrier: "AA" },
    ],
  };
}

const FLIGHT: FlightResult = {
  id: "f1",
  provider: "ignav",
  bookable: true,
  ignavId: "ig1",
  price: 500,
  currency: "USD",
  outbound: leg("2026-10-05"),
  inbound: leg("2026-10-12"),
  bookingUrl: "",
  priceUsd: 500,
};

const HOTEL: HotelRate = {
  id: "h1",
  hotelId: "hh1",
  hotelName: "Meliá",
  stars: 4,
  price: { net: 240, gross: 300, markup: 60, markupPercent: 25, currency: "USD" },
  priceUsd: 300,
};

describe("quoteReducer", () => {
  it("initialQuoteSession toma el markup de agencia y arranca vacío", () => {
    const s = initialQuoteSession(25);
    expect(s.commercial.markupPercent).toBe(25);
    expect(s.selection.flight).toBeNull();
    expect(s.selection.package).toBeNull();
  });

  it("SELECT_FLIGHT sin hotel setea el vuelo y deja el paquete en null", () => {
    const s = quoteReducer(initialQuoteSession(), { type: "SELECT_FLIGHT", flight: FLIGHT });
    expect(s.selection.flight).toBe(FLIGHT);
    expect(s.selection.package).toBeNull();
  });

  it("SELECT_HOTEL con vuelo ya elegido puebla selection.package (vuelo+hotel en USD)", () => {
    let s = quoteReducer(initialQuoteSession(), { type: "SELECT_FLIGHT", flight: FLIGHT });
    s = quoteReducer(s, { type: "SELECT_HOTEL", hotel: HOTEL });
    expect(s.selection.package).not.toBeNull();
    expect(s.selection.package!.totalUsd).toBe(800);
  });

  it("SET_MARKUP no toca la selección y conserva el paquete", () => {
    let s = quoteReducer(initialQuoteSession(), { type: "SELECT_FLIGHT", flight: FLIGHT });
    s = quoteReducer(s, { type: "SELECT_HOTEL", hotel: HOTEL });
    s = quoteReducer(s, { type: "SET_MARKUP", percent: 10 });
    expect(s.commercial.markupPercent).toBe(10);
    expect(s.selection.flight).toBe(FLIGHT);
    expect(s.selection.hotel).toBe(HOTEL);
    expect(s.selection.package).not.toBeNull();
  });

  it("SET_HOTEL_SEARCH con fechas distintas al vuelo marca dateMismatch en el paquete", () => {
    let s = quoteReducer(initialQuoteSession(), { type: "SELECT_FLIGHT", flight: FLIGHT });
    s = quoteReducer(s, { type: "SELECT_HOTEL", hotel: HOTEL });
    s = quoteReducer(s, {
      type: "SET_HOTEL_SEARCH",
      search: { checkIn: "2026-10-06", checkOut: "2026-10-13", guests: 2 },
    });
    expect(s.selection.package!.dateMismatch).toBe(true);
  });

  it("RESET limpia la selección pero conserva el markup", () => {
    let s = quoteReducer(initialQuoteSession(30), { type: "SELECT_FLIGHT", flight: FLIGHT });
    s = quoteReducer(s, { type: "RESET" });
    expect(s.selection.flight).toBeNull();
    expect(s.selection.package).toBeNull();
    expect(s.commercial.markupPercent).toBe(30);
  });
});
