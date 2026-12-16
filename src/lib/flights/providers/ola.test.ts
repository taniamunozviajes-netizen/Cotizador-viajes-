import { describe, expect, it } from "vitest";
import { withAnnotations } from "../annotate";
import type { FlightSearchParams } from "../types";
import { mapOlaFlightItems, olaProvider } from "./ola";

const PARAMS: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2027-02-10",
  returnDate: "2027-02-17",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: null,
  market: "AR",
  currency: "USD",
};

describe("olaProvider (aéreos OLA Mayorista)", () => {
  it("aplica el markup fijo en USD sobre el neto de OLA y conserva condiciones", async () => {
    const raw = {
      originCode: 281,
      destinationCode: 1038,
      deepLink:
        "https://www.ola.com.ar/buscar/aereos?des=281.1038&dte=2027-02-10.2027-02-17&pax=1.0.0&usd=1",
      itineraries: [
        {
          ref: "DL101_DL102_0",
          carrier: "DL",
          price: 800.24,
          currency: "USD",
          bags: { carryOn: 1, checked: 0 },
          conditions: { changeable: true, refundable: false },
          outbound: {
            carrier: "DL",
            durationMinutes: 640,
            stops: 1,
            segments: [
              {
                from: "EZE",
                to: "MIA",
                departsAt: "2027-02-10T21:15:00",
                arrivesAt: "2027-02-11T07:55:00",
                carrier: "DL",
                flightNumber: "101",
                durationMinutes: 640,
              },
            ],
          },
          inbound: {
            carrier: "DL",
            durationMinutes: 610,
            stops: 1,
            segments: [
              {
                from: "MIA",
                to: "EZE",
                departsAt: "2027-02-17T19:30:00",
                arrivesAt: "2027-02-18T05:40:00",
                carrier: "DL",
                flightNumber: "102",
                durationMinutes: 610,
              },
            ],
          },
        },
      ],
    };

    const mapped = mapOlaFlightItems(raw, PARAMS, 250);
    expect(mapped).toHaveLength(1);
    const f = mapped[0];
    expect(f.provider).toBe("ola");
    expect(f.bookable).toBe(true);
    expect(f.priceBreakdown).toMatchObject({
      net: 800.24,
      markup: 250,
      gross: 1050.24,
      currency: "USD",
    });
    expect(f.price).toBe(1050.24);
    expect(f.bags).toEqual({ carryOn: 1, checked: 0 });
    expect(f.conditions).toMatchObject({
      changeable: true,
      refundable: false,
      bags: { carryOn: 1, checked: 0 },
    });

    const links = await olaProvider.getBookingLinks!(f.providerRef!, PARAMS);
    expect(links).toHaveLength(1);
    expect(links[0].providerName).toBe("Ver en OLA");
    expect(links[0].url).toContain("des=281.1038");
  });

  it("withAnnotations preserva provenance.conditions y completa provenance.usd", async () => {
    const fakeProvider = withAnnotations({
      ...olaProvider,
      async search(p) {
        return mapOlaFlightItems(
          {
            originCode: 281,
            destinationCode: 1038,
            itineraries: [
              {
                ref: "AR1302",
                carrier: "AR",
                price: 900,
                currency: "USD",
                bags: { carryOn: 1, checked: 1 },
                conditions: { changeable: true, refundable: false },
                outbound: {
                  carrier: "AR",
                  durationMinutes: 540,
                  stops: 0,
                  segments: [
                    {
                      from: p.origin,
                      to: p.destination,
                      departsAt: "2027-02-10T23:00:00",
                      arrivesAt: "2027-02-11T08:00:00",
                      carrier: "AR",
                    },
                  ],
                },
                inbound: null,
              },
            ],
          },
          p,
          300,
        );
      },
    });

    const res = await fakeProvider.search({ ...PARAMS, returnDate: undefined });
    expect(res[0].priceUsd).toBe(1200);
    expect(res[0].provenance?.usd.amount).toBe(1200);
    expect(res[0].provenance?.conditions?.refundable).toBe(false);
  });
});
