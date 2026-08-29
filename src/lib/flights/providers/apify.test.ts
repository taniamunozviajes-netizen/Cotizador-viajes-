import { describe, expect, it } from "vitest";
import { mapApifyItems } from "./apify";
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

// Salida del actor con CLAVES PLANAS (formato memo23).
const flatItems = [
  {
    "price-usd": 815,
    "carrier-code": "AA",
    "carrier-name": "American Airlines",
    stops: 0,
    "duration-minutes": 540,
    "booking-token": "tok-1",
    "segments-0-departure-airport-code": "EZE",
    "segments-0-arrival-airport-code": "MIA",
    "segments-0-departure-date": "2026-09-10",
    "segments-0-departure-time": "22:10",
    "segments-0-arrival-date": "2026-09-11",
    "segments-0-arrival-time": "06:40",
    "segments-0-carrier-code": "AA",
    "segments-0-flight-number": "908",
    "segments-0-aircraft": "Boeing 777",
    "segments-0-duration-minutes": 540,
  },
  {
    // itinerario con 2 segmentos (con escala)
    "price-usd": 690,
    "carrier-code": "CM",
    stops: 1,
    "booking-token": "tok-2",
    "segments-0-departure-airport-code": "EZE",
    "segments-0-arrival-airport-code": "PTY",
    "segments-0-departure-date": "2026-09-10",
    "segments-0-departure-time": "09:00",
    "segments-1-departure-airport-code": "PTY",
    "segments-1-arrival-airport-code": "MIA",
    "segments-1-departure-date": "2026-09-10",
    "segments-1-departure-time": "15:00",
  },
];

describe("mapApifyItems", () => {
  it("normaliza claves planas, marca referencia y ordena por precio", () => {
    const results = mapApifyItems(flatItems, params);
    expect(results).toHaveLength(2);

    const cheapest = results[0];
    expect(cheapest.price).toBe(690);
    expect(cheapest.provider).toBe("apify-gflights");
    expect(cheapest.bookable).toBe(false);
    expect(cheapest.providerRef).toBe("tok-2");
    expect(cheapest.outbound.segments).toHaveLength(2);
    expect(cheapest.outbound.segments[0].to).toBe("PTY");

    const direct = results[1];
    expect(direct.price).toBe(815);
    expect(direct.outbound.segments[0].departsAt).toBe("2026-09-10T22:10:00");
    expect(direct.outbound.segments[0].flightNumber).toBe("908");
  });

  it("acepta también { items: [...] } y descarta precios <= 0", () => {
    const wrapped = { items: [{ "price-usd": 0, "carrier-code": "AA" }, flatItems[0]] };
    const results = mapApifyItems(wrapped, params);
    expect(results).toHaveLength(1);
    expect(results[0].price).toBe(815);
  });

  it("tolera formas vacías", () => {
    expect(mapApifyItems([], params)).toEqual([]);
    expect(mapApifyItems({}, params)).toEqual([]);
  });

  // Formato REAL del actor memo23/google-flights-scraper (verificado en vivo):
  // from-code/to-code, segments-N-depart/arrive ISO, segments-N-airline (nombre).
  it("mapea el shape REAL del actor (from-code, depart ISO, airline nombre)", () => {
    const real = [
      {
        "price-usd": 371,
        price: 371,
        "carrier-code": "AA",
        "carrier-name": "American",
        stops: 0,
        "duration-minutes": 550,
        "booking-token": "tok-real",
        "from-code": "EZE",
        "to-code": "MIA",
        "segments-0-from-code": "EZE",
        "segments-0-to-code": "MIA",
        "segments-0-depart": "2026-09-15T20:45",
        "segments-0-arrive": "2026-09-16T04:55",
        "segments-0-airline": "American",
        "segments-0-flight-number": "AA900",
        "segments-0-aircraft": "Boeing 777",
        "segments-0-duration-minutes": 550,
      },
    ];
    const [r] = mapApifyItems(real, params);
    expect(r.price).toBe(371);
    expect(r.providerRef).toBe("tok-real");
    const s = r.outbound.segments[0];
    expect(s.from).toBe("EZE");
    expect(s.to).toBe("MIA");
    expect(s.departsAt).toBe("2026-09-15T20:45:00");
    expect(s.arrivesAt).toBe("2026-09-16T04:55:00");
    expect(s.carrier).toBe("AA"); // derivado del nº de vuelo AA900
    expect(s.operatingCarrier).toBe("American");
    expect(s.flightNumber).toBe("AA900");
    expect(s.aircraft).toBe("Boeing 777");
    expect(s.durationMinutes).toBe(550);
  });
});
