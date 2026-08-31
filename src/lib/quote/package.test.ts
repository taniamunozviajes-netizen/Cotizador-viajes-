import { describe, expect, it } from "vitest";
import { buildPackage } from "./package";
import type { FlightResult, FlightLeg } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";

function leg(depDate: string): FlightLeg {
  return {
    carrier: "AA",
    durationMinutes: 600,
    stops: 0,
    segments: [
      {
        from: "EZE",
        to: "MAD",
        departsAt: `${depDate}T22:00`,
        arrivesAt: `${depDate}T23:30`,
        carrier: "AA",
      },
    ],
  };
}

function flight(over: Partial<FlightResult> = {}): FlightResult {
  return {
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
    ...over,
  };
}

function hotel(over: Partial<HotelRate> = {}): HotelRate {
  return {
    id: "h1",
    hotelId: "hh1",
    hotelName: "Meliá",
    stars: 4,
    price: { net: 240, gross: 300, markup: 60, markupPercent: 25, currency: "USD" },
    priceUsd: 300,
    ...over,
  };
}

describe("buildPackage", () => {
  it("suma vuelo+hotel en USD y deriva las noches del vuelo", () => {
    const pkg = buildPackage(flight(), hotel(), null);
    expect(pkg).not.toBeNull();
    expect(pkg!.totalUsd).toBe(800); // 500 + 300
    expect(pkg!.scoreCandidate.priceUsd).toBe(800);
    expect(pkg!.checkIn).toBe("2026-10-05");
    expect(pkg!.checkOut).toBe("2026-10-12");
    expect(pkg!.nights).toBe(7);
    expect(pkg!.dateMismatch).toBe(false);
    expect(pkg!.currencyNote).toBeUndefined();
    expect(pkg!.scoreCandidate.hotelStars).toBe(4);
    expect(pkg!.scoreCandidate.hotelPriceUsd).toBe(300);
  });

  it("marca dateMismatch cuando el hotel se buscó con otras fechas", () => {
    const pkg = buildPackage(flight(), hotel(), {
      checkIn: "2026-10-06",
      checkOut: "2026-10-13",
    });
    expect(pkg!.dateMismatch).toBe(true);
  });

  it("no marca dateMismatch cuando las fechas coinciden", () => {
    const pkg = buildPackage(flight(), hotel(), {
      checkIn: "2026-10-05",
      checkOut: "2026-10-12",
    });
    expect(pkg!.dateMismatch).toBe(false);
  });

  it("devuelve null cuando el vuelo no tiene precio comparable en USD", () => {
    const noUsd = flight({ priceUsd: undefined, currency: "ARS" });
    expect(buildPackage(noUsd, hotel(), null)).toBeNull();
  });

  it("deja currencyNote y total solo-vuelo cuando el hotel no tiene USD", () => {
    const noUsdHotel = hotel({
      priceUsd: null,
      price: { net: 240, gross: 300, markup: 60, markupPercent: 25, currency: "ARS" },
    });
    const pkg = buildPackage(flight(), noUsdHotel, null);
    expect(pkg).not.toBeNull();
    expect(pkg!.totalUsd).toBe(500); // solo vuelo
    expect(pkg!.currencyNote).toContain("ARS");
  });
});
