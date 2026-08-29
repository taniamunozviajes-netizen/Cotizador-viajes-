import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/errors";
import { parseLiteApiRates } from "./client";
import type { HotelSearchParams } from "./types";

const params: HotelSearchParams = {
  destination: "Miami",
  countryCode: "US",
  checkIn: "2026-09-10",
  checkOut: "2026-09-14",
  guests: 2,
  currency: "USD",
  market: "AR",
};

const meta = new Map([
  ["lp69a11", { name: "Gran Hotel Central", stars: 5, city: "Miami" }],
]);

// Respuesta con la forma REAL de /hotels/rates (v3.0).
const realShape = {
  data: [
    {
      hotelId: "lp69a11",
      roomTypes: [
        {
          offerId: "offer-abc",
          rates: [
            {
              name: "Standard King , 1 King Bed",
              retailRate: { total: [{ amount: 832.12, currency: "USD" }] },
            },
            {
              name: "Deluxe",
              retailRate: { total: [{ amount: 700, currency: "USD" }] },
            },
          ],
        },
      ],
    },
  ],
};

describe("parseLiteApiRates", () => {
  it("toma el neto más barato, aplica nuestro markup y usa el nombre del hotel", () => {
    const rates = parseLiteApiRates(realShape, meta, params, 15);
    expect(rates).toHaveLength(1);
    const r = rates[0];
    expect(r.hotelName).toBe("Gran Hotel Central");
    expect(r.stars).toBe(5);
    // neto más barato = 700; markup 15% -> gross 805, ganancia 105
    expect(r.price.net).toBe(700);
    expect(r.price.markup).toBe(105);
    expect(r.price.gross).toBe(805);
    expect(r.price.markupPercent).toBe(15);
    expect(r.offerId).toBe("offer-abc");
  });

  it("lanza ApiError con no_availability cuando el body trae error 2001", () => {
    expect(() =>
      parseLiteApiRates({ error: { code: 2001, message: "no availability found" } }, meta, params, 15),
    ).toThrow(ApiError);
  });

  it("tolera data vacía", () => {
    expect(parseLiteApiRates({ data: [] }, meta, params, 15)).toEqual([]);
  });
});
