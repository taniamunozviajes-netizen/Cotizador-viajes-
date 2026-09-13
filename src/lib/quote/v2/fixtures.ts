/** Fixtures compartidos por los tests de v2 (no es un test: vitest no lo corre). */

import type { FlightLeg, FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";

export const NOW = "2026-09-13T12:00:00.000Z";

export function leg(from: string, to: string, depDate: string, carrier = "LA"): FlightLeg {
  return {
    carrier,
    durationMinutes: 580,
    stops: 0,
    segments: [
      { from, to, departsAt: `${depDate}T08:15`, arrivesAt: `${depDate}T17:55`, carrier },
    ],
  };
}

/** Vuelo vendible EZE⇄GIG 20→27 sep, neto 992, markup 25% → venta 1.240, 2 adultos. */
export function flight(over: Partial<FlightResult> = {}): FlightResult {
  return {
    id: "f1",
    provider: "ignav",
    bookable: true,
    ignavId: "ig1",
    price: 1240,
    priceBreakdown: { net: 992, gross: 1240, markup: 248, markupPercent: 25, currency: "USD" },
    currency: "USD",
    outbound: leg("EZE", "GIG", "2026-09-20"),
    inbound: leg("GIG", "EZE", "2026-09-27"),
    bookingUrl: "",
    priceUsd: 1240,
    fxRate: 1,
    confidence: "confirmed",
    kind: "sellable",
    fetchedAt: NOW,
    ...over,
  };
}

/** Hotel Windsor, neto 776, markup 25% → venta 970. */
export function hotel(over: Partial<HotelRate> = {}): HotelRate {
  return {
    id: "h1",
    hotelId: "hh1",
    hotelName: "Windsor Copa",
    stars: 4,
    price: { net: 776, gross: 970, markup: 194, markupPercent: 25, currency: "USD" },
    priceUsd: 970,
    fxRate: 1,
    ...over,
  };
}

export const PAX2 = { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 };
export const SEARCH = { checkIn: "2026-09-20", checkOut: "2026-09-27", guests: 2 };
