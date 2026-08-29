import { describe, expect, it } from "vitest";
import { applyFlightPricing } from "./pricing";
import type { FlightResult } from "./types";

function base(price: number, provider: string, bookable: boolean): FlightResult {
  return {
    id: "x",
    provider,
    bookable,
    ignavId: bookable ? "x" : "",
    price,
    currency: "USD",
    outbound: {
      carrier: "AA",
      durationMinutes: 480,
      stops: 0,
      segments: [{ from: "EZE", to: "MIA", departsAt: "", arrivesAt: "", carrier: "AA" }],
    },
    inbound: null,
    bookingUrl: "",
  };
}

describe("applyFlightPricing", () => {
  it("aplica markup a fuentes reservables: price pasa a ser el gross", () => {
    const [r] = applyFlightPricing([base(1000, "ignav", true)], true, 15);
    expect(r.price).toBe(1150); // 1000 + 15%
    expect(r.priceBreakdown).toEqual({
      net: 1000,
      gross: 1150,
      markup: 150,
      markupPercent: 15,
      currency: "USD",
    });
  });

  it("NO marca up fuentes de referencia: net == gross, markup 0", () => {
    const [r] = applyFlightPricing([base(1000, "itamx", false)], false, 0);
    expect(r.price).toBe(1000);
    expect(r.priceBreakdown?.markup).toBe(0);
    expect(r.priceBreakdown?.net).toBe(1000);
    expect(r.priceBreakdown?.gross).toBe(1000);
  });

  it("no muta la lista original", () => {
    const input = [base(500, "ignav", true)];
    const out = applyFlightPricing(input, true, 10);
    expect(input[0].price).toBe(500);
    expect(out[0].price).toBe(550);
  });
});
