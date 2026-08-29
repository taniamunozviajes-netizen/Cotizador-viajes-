import { describe, expect, it } from "vitest";
import { mapLiteApiItems } from "./liteapi";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-10-04",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

// Shape real de LiteAPI /flights/rates (recortado), verificado contra prod.
const realShape = {
  data: [
    {
      journeys: [
        {
          cheapestOffer: {
            offerId: "h6NwaWTZ_offer_directo",
            pricing: { display: { total: 372.47, currency: "USD", base: 227.69, taxes: 144.78 } },
            baggage: { hasCarryOnBag: true, hasCheckedBag: false },
          },
          segments: [
            {
              originCode: "EZE",
              destinationCode: "MIA",
              departureTime: "2026-10-04T22:10:00",
              arrivalTime: "2026-10-05T07:25:00",
              direction: "OUTBOUND",
              carrier: { marketingCode: "AR", marketingName: "Aerolineas Argentinas", operatingName: "Aerolineas Argentinas" },
              flight: { marketingNumber: "1304", operatingNumber: "1304" },
              duration: { minutes: 555 },
            },
          ],
        },
        {
          // más caro y con escala (2 segmentos) → debe quedar segundo
          cheapestOffer: {
            offerId: "h6NwaWTZ_offer_escala",
            pricing: { display: { total: 498.1, currency: "USD" } },
            baggage: { hasCarryOnBag: true, hasCheckedBag: true },
          },
          segments: [
            { originCode: "EZE", destinationCode: "BOG", departureTime: "2026-10-04T09:00:00", arrivalTime: "2026-10-04T13:00:00", direction: "OUTBOUND", carrier: { marketingCode: "AV", marketingName: "Avianca" }, flight: { marketingNumber: "84" }, duration: { minutes: 300 } },
            { originCode: "BOG", destinationCode: "MIA", departureTime: "2026-10-04T15:00:00", arrivalTime: "2026-10-04T18:30:00", direction: "OUTBOUND", carrier: { marketingCode: "AV", marketingName: "Avianca" }, flight: { marketingNumber: "20" }, duration: { minutes: 210 } },
          ],
        },
      ],
    },
  ],
};

describe("mapLiteApiItems", () => {
  it("normaliza el contrato de LiteAPI, marca reservable y ordena por precio (neto)", () => {
    const results = mapLiteApiItems(realShape, params);
    expect(results).toHaveLength(2);

    const cheapest = results[0];
    expect(cheapest.price).toBe(372.47); // neto, sin markup todavía
    expect(cheapest.provider).toBe("liteapi");
    expect(cheapest.bookable).toBe(true);
    expect(cheapest.providerRef).toBe("h6NwaWTZ_offer_directo");
    expect(cheapest.outbound.carrier).toBe("Aerolineas Argentinas");
    expect(cheapest.outbound.stops).toBe(0);
    expect(cheapest.outbound.segments[0].flightNumber).toBe("1304");
    expect(cheapest.bags?.carryOn).toBe(1);
    expect(cheapest.bags?.checked).toBe(0);

    const other = results[1];
    expect(other.price).toBe(498.1);
    expect(other.outbound.stops).toBe(1); // 2 segmentos (EZE-BOG-MIA)
    expect(other.outbound.segments[1].to).toBe("MIA");
    expect(other.bags?.checked).toBe(1);
  });

  it("separa ida y vuelta por `direction` en round-trip", () => {
    const rt = {
      data: [
        {
          journeys: [
            {
              cheapestOffer: { offerId: "rt-1", pricing: { display: { total: 673.65, currency: "USD" } } },
              segments: [
                { originCode: "EZE", destinationCode: "MIA", departureTime: "2026-10-04T22:10:00", arrivalTime: "2026-10-05T07:25:00", direction: "OUTBOUND", carrier: { marketingCode: "AA", marketingName: "American" }, flight: { marketingNumber: "900" }, duration: { minutes: 555 } },
                { originCode: "MIA", destinationCode: "EZE", departureTime: "2026-10-14T20:00:00", arrivalTime: "2026-10-15T06:00:00", direction: "INBOUND", carrier: { marketingCode: "AA", marketingName: "American" }, flight: { marketingNumber: "901" }, duration: { minutes: 600 } },
              ],
            },
          ],
        },
      ],
    };
    const [r] = mapLiteApiItems(rt, params);
    expect(r.price).toBe(673.65);
    expect(r.outbound.segments[0].from).toBe("EZE");
    expect(r.inbound).not.toBeNull();
    expect(r.inbound!.segments[0].from).toBe("MIA");
    expect(r.inbound!.segments[0].to).toBe("EZE");
  });

  it("descarta journeys sin precio o sin segmentos y tolera formas vacías", () => {
    const raw = {
      data: [
        {
          journeys: [
            { cheapestOffer: { pricing: { display: { total: 0 } } }, segments: [{ originCode: "EZE", destinationCode: "MIA", direction: "OUTBOUND" }] },
            { cheapestOffer: { pricing: { display: { total: 300 } } }, segments: [] },
          ],
        },
      ],
    };
    expect(mapLiteApiItems(raw, params)).toHaveLength(0);
    expect(mapLiteApiItems({}, params)).toEqual([]);
    expect(mapLiteApiItems(null, params)).toEqual([]);
  });
});
