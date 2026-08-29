import { describe, expect, it } from "vitest";
import { mapSearchApiItems, buildSearchApiUrl } from "./searchapi";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-10-22",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

// Forma real (recortada) de SearchApi google_flights (compatible SerpApi).
const raw = {
  currency: "USD",
  best_flights: [
    {
      flights: [
        {
          departure_airport: { id: "EZE", date: "2026-10-22", time: "03:55" },
          arrival_airport: { id: "LIM", date: "2026-10-22", time: "06:45" },
          duration: 290,
          airplane: "Airbus A320",
          airline: "LATAM",
          flight_number: "LA 2376",
          is_overnight: true,
        },
        {
          departure_airport: { id: "LIM", date: "2026-10-22", time: "08:00" },
          arrival_airport: { id: "MIA", date: "2026-10-22", time: "14:00" },
          duration: 360,
          airline: "LATAM",
          flight_number: "LA 2470",
        },
      ],
      layovers: [{ id: "LIM", duration: 75 }],
      total_duration: 745,
      price: 387,
      type: "One way",
      booking_token: "abcdef1234567890abcdef1234567890XYZ",
    },
  ],
  other_flights: [
    {
      flights: [
        {
          departure_airport: { id: "EZE", date: "2026-10-22", time: "07:35" },
          arrival_airport: { id: "MIA", date: "2026-10-22", time: "21:35" },
          duration: 600,
          airline: "American",
          flight_number: "AA 900",
        },
      ],
      total_duration: 600,
      price: 512,
      type: "One way",
      booking_token: "zzz999",
    },
  ],
};

describe("mapSearchApiItems", () => {
  it("normaliza best+other, arma segmentos y ordena por precio (source=searchapi)", () => {
    const results = mapSearchApiItems(raw, params);
    expect(results).toHaveLength(2);

    const cheapest = results[0];
    expect(cheapest.price).toBe(387);
    expect(cheapest.provider).toBe("searchapi");
    expect(cheapest.bookable).toBe(false);
    expect(cheapest.currency).toBe("USD");
    expect(cheapest.outbound.segments).toHaveLength(2);
    expect(cheapest.outbound.stops).toBe(1); // 1 layover
    expect(cheapest.outbound.segments[0].from).toBe("EZE");
    expect(cheapest.outbound.segments[0].carrier).toBe("LA");
    expect(cheapest.outbound.segments[0].flightNumber).toBe("2376");
    expect(cheapest.outbound.segments[0].departsAt).toBe("2026-10-22T03:55:00");
    expect(cheapest.providerRef).toContain("abcdef");

    expect(results[1].price).toBe(512);
    expect(results[1].outbound.segments[0].carrier).toBe("AA");
  });

  it("descarta items sin precio o sin segmentos y tolera formas vacías", () => {
    expect(mapSearchApiItems({ best_flights: [{ price: 0, flights: [] }] }, params)).toHaveLength(0);
    expect(mapSearchApiItems({}, params)).toEqual([]);
    expect(mapSearchApiItems(null, params)).toEqual([]);
  });
});

describe("buildSearchApiUrl", () => {
  it("arma one-way / round-trip con los parámetros correctos", () => {
    const ow = buildSearchApiUrl(params, "https://x/api", "KEY");
    expect(ow).toContain("engine=google_flights");
    expect(ow).toContain("flight_type=one_way");
    expect(ow).toContain("departure_id=EZE");
    expect(ow).toContain("travel_class=1");
    expect(ow).not.toContain("return_date");

    const rt = buildSearchApiUrl({ ...params, returnDate: "2026-10-30", maxStops: 0 }, "https://x/api", "KEY");
    expect(rt).toContain("flight_type=round_trip");
    expect(rt).toContain("return_date=2026-10-30");
    expect(rt).toContain("stops=1"); // maxStops 0 -> nonstop
  });
});
