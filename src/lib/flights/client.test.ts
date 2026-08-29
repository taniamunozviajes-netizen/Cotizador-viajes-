import { describe, expect, it } from "vitest";
import { parseIgnavResponse } from "./client";
import type { FlightSearchParams } from "./types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-09-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "AR",
  currency: "USD",
};

// Respuesta con la forma REAL de Ignav (ItineraryModel).
const realShape = {
  itineraries: [
    {
      price: { amount: 520, currency: "USD", status: "verified" },
      cabin_class: "economy",
      requires_self_transfer: false,
      bags: { carry_on: 1, checked: 0 },
      outbound: {
        carrier: "American",
        duration_minutes: 600,
        segments: [
          {
            marketing_carrier_code: "AA",
            flight_number: "900",
            operating_carrier_name: "American Airlines",
            aircraft: "Boeing 787",
            departure_airport: "EZE",
            departure_time_local: "2026-09-10T08:00:00",
            arrival_airport: "MIA",
            arrival_time_local: "2026-09-10T18:00:00",
            duration_minutes: 600,
          },
        ],
      },
      ignav_id: "id-aa",
    },
    {
      price: { amount: 419, currency: "USD" },
      outbound: {
        carrier: "LATAM",
        segments: [
          { marketing_carrier_code: "LA", departure_airport: "EZE", arrival_airport: "PTY", departure_time_local: "2026-09-10T09:00:00", arrival_time_local: "2026-09-10T13:00:00" },
          { marketing_carrier_code: "LA", departure_airport: "PTY", arrival_airport: "MIA", departure_time_local: "2026-09-10T15:00:00", arrival_time_local: "2026-09-10T18:00:00" },
        ],
      },
      ignav_id: "id-la",
    },
  ],
};

describe("parseIgnavResponse", () => {
  it("normaliza a la estructura de legs, ordena por precio y trae el detalle rico", () => {
    const results = parseIgnavResponse(realShape, params);
    expect(results).toHaveLength(2);

    const cheapest = results[0];
    expect(cheapest.ignavId).toBe("id-la");
    expect(cheapest.price).toBe(419);
    expect(cheapest.outbound.carrier).toBe("LATAM");
    expect(cheapest.outbound.stops).toBe(1); // 2 segmentos -> 1 escala
    expect(cheapest.outbound.segments[0].to).toBe("PTY");

    const aa = results[1];
    expect(aa.price).toBe(520);
    expect(aa.outbound.stops).toBe(0);
    expect(aa.outbound.segments[0].flightNumber).toBe("900");
    expect(aa.outbound.segments[0].aircraft).toBe("Boeing 787");
    expect(aa.outbound.segments[0].operatingCarrier).toBe("American Airlines");
    expect(aa.cabinClass).toBe("economy");
    expect(aa.bags?.carryOn).toBe(1);
    expect(aa.requiresSelfTransfer).toBe(false);
    expect(aa.bookingUrl).toBe(""); // se resuelve on-demand
    expect(aa.inbound).toBeNull();
  });

  it("parsea el tramo de vuelta (inbound) en round-trip", () => {
    const rt = {
      itineraries: [
        {
          price: { amount: 900, currency: "USD" },
          outbound: { segments: [{ departure_airport: "EZE", arrival_airport: "MIA", marketing_carrier_code: "AA" }] },
          inbound: { segments: [{ departure_airport: "MIA", arrival_airport: "EZE", marketing_carrier_code: "AA" }] },
          ignav_id: "rt-1",
        },
      ],
    };
    const results = parseIgnavResponse(rt, params);
    expect(results[0].inbound).not.toBeNull();
    expect(results[0].inbound?.segments[0].from).toBe("MIA");
  });

  it("descarta itinerarios sin precio o sin tramo de ida", () => {
    const raw = {
      itineraries: [
        { ignav_id: "x", price: { amount: 0 }, outbound: { segments: [{ departure_airport: "EZE", arrival_airport: "MIA" }] } },
        { ignav_id: "y", price: { amount: 300 }, outbound: { segments: [] } },
      ],
    };
    expect(parseIgnavResponse(raw, params)).toHaveLength(0);
  });

  it("tolera una respuesta vacía o con forma inesperada", () => {
    expect(parseIgnavResponse({}, params)).toEqual([]);
    expect(parseIgnavResponse(null, params)).toEqual([]);
  });
});
