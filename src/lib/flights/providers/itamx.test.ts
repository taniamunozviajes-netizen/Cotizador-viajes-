import { describe, expect, it } from "vitest";
import { mapItamxItems } from "./itamx";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-09-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

// Contrato limpio que devuelve el sidecar de itamx.
const cleanShape = {
  itineraries: [
    {
      price: 812.34,
      currency: "USD",
      cabinClass: "economy",
      ref: "sol-1",
      outbound: {
        carrier: "AA",
        durationMinutes: 540,
        segments: [
          {
            from: "EZE",
            to: "MIA",
            departsAt: "2026-09-10T22:10:00",
            arrivesAt: "2026-09-11T06:40:00",
            carrier: "AA",
            operatingCarrier: "American Airlines",
            flightNumber: "908",
            aircraft: "Boeing 777",
            durationMinutes: 540,
          },
        ],
      },
      inbound: null,
    },
    {
      // fallback a nombres crudos (displayTotal, snake_case)
      displayTotal: 640,
      outbound: {
        segments: [
          { origin: "EZE", destination: "PTY", departure: "2026-09-10T09:00:00", arrival: "2026-09-10T13:00:00", airline: "CM" },
          { origin: "PTY", destination: "MIA", departure: "2026-09-10T15:00:00", arrival: "2026-09-10T18:00:00", airline: "CM" },
        ],
      },
    },
  ],
};

describe("mapItamxItems", () => {
  it("normaliza el contrato del sidecar, marca referencia y ordena por precio", () => {
    const results = mapItamxItems(cleanShape, params);
    expect(results).toHaveLength(2);

    // ordenado asc: 640 primero
    const cheapest = results[0];
    expect(cheapest.price).toBe(640);
    expect(cheapest.provider).toBe("itamx");
    expect(cheapest.bookable).toBe(false);
    expect(cheapest.ignavId).toBe("");
    expect(cheapest.outbound.stops).toBe(1); // 2 segmentos
    expect(cheapest.outbound.segments[0].to).toBe("PTY");

    const other = results[1];
    expect(other.price).toBe(812.34);
    expect(other.providerRef).toBe("sol-1");
    expect(other.outbound.segments[0].flightNumber).toBe("908");
    expect(other.outbound.segments[0].aircraft).toBe("Boeing 777");
  });

  it("honra el `stops` a nivel de tramo (un segmento, N escalas) del sidecar", () => {
    const raw = {
      itineraries: [
        {
          price: 700,
          currency: "USD",
          ref: "s1",
          outbound: {
            carrier: "Copa",
            durationMinutes: 700,
            stops: 1, // 1 escala aunque venga un solo segmento
            segments: [
              { from: "EZE", to: "MIA", departsAt: "2026-09-10T09:00:00", arrivesAt: "2026-09-10T20:40:00", carrier: "CM" },
            ],
          },
          inbound: null,
        },
      ],
    };
    const [r] = mapItamxItems(raw, params);
    expect(r.outbound.stops).toBe(1);
    expect(r.outbound.segments).toHaveLength(1);
  });

  it("descarta itinerarios sin precio o sin segmentos y tolera formas vacías", () => {
    const raw = {
      itineraries: [
        { price: 0, outbound: { segments: [{ from: "EZE", to: "MIA" }] } },
        { price: 300, outbound: { segments: [] } },
      ],
    };
    expect(mapItamxItems(raw, params)).toHaveLength(0);
    expect(mapItamxItems({}, params)).toEqual([]);
    expect(mapItamxItems(null, params)).toEqual([]);
  });
});
