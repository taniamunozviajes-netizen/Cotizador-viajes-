import { describe, expect, it } from "vitest";
import { longestLayoverMinutes, normalizeItinerary, stableItineraryId } from "./itinerary";
import type { FlightResult } from "./types";

function flight(over: Partial<FlightResult> = {}): FlightResult {
  return {
    id: "ignav-abc",
    provider: "ignav",
    bookable: true,
    ignavId: "tok-1",
    price: 210,
    priceUsd: 210,
    currency: "USD",
    outbound: {
      carrier: "AR",
      durationMinutes: 300,
      stops: 1,
      segments: [
        { from: "TUC", to: "COR", departsAt: "2027-01-05T06:00:00", arrivesAt: "2027-01-05T07:10:00", carrier: "AR", flightNumber: "1501" },
        { from: "COR", to: "AEP", departsAt: "2027-01-05T09:40:00", arrivesAt: "2027-01-05T11:15:00", carrier: "AR", flightNumber: "1502" },
      ],
    },
    inbound: null,
    bookingUrl: "",
    bags: { checked: 1 },
    ...over,
  };
}

describe("itinerario normalizado", () => {
  it("expone la duración de cada escala y la más larga", () => {
    const n = normalizeItinerary(flight());
    expect(n.layovers).toEqual([{ airport: "COR", minutes: 150, leg: "outbound" }]);
    expect(n.longestLayoverMinutes).toBe(150);
    expect(n).toMatchObject({
      departureDate: "2027-01-05",
      origin: "TUC",
      destination: "AEP",
      priceUsd: 210,
      stops: 1,
      departureTime: "06:00",
      arrivalTime: "11:15",
      carriers: ["AR"],
      checkedBags: 1,
      offerId: "ignav-abc",
      returnDate: null,
    });
  });

  it("un directo espera 0; una escala sin horarios es dato faltante (null)", () => {
    const direct = flight({
      outbound: {
        carrier: "AR",
        durationMinutes: 110,
        stops: 0,
        segments: [{ from: "TUC", to: "AEP", departsAt: "2027-01-05T06:00:00", arrivesAt: "2027-01-05T07:50:00", carrier: "AR" }],
      },
    });
    expect(longestLayoverMinutes(direct)).toBe(0);
    const opaque = flight({ outbound: { carrier: "AR", durationMinutes: 300, stops: 1, segments: [] } });
    expect(longestLayoverMinutes(opaque)).toBeNull();
  });

  it("cuenta la vuelta: la escala más larga es la peor de los dos tramos", () => {
    const rt = flight({
      inbound: {
        carrier: "AR",
        durationMinutes: 500,
        stops: 1,
        segments: [
          { from: "AEP", to: "COR", departsAt: "2027-01-12T08:00:00", arrivesAt: "2027-01-12T09:30:00", carrier: "AR" },
          { from: "COR", to: "TUC", departsAt: "2027-01-12T14:30:00", arrivesAt: "2027-01-12T15:40:00", carrier: "AR" },
        ],
      },
    });
    expect(longestLayoverMinutes(rt)).toBe(300);
    expect(normalizeItinerary(rt).returnDate).toBe("2027-01-12");
    // Escalas por tramo: 1 de ida + 1 de vuelta es "1 escala", no 2 (las dos siguen en layovers).
    expect(normalizeItinerary(rt).stops).toBe(1);
    expect(normalizeItinerary(rt).layovers).toHaveLength(2);
    const back2 = flight({ inbound: { ...rt.inbound!, stops: 2 } });
    expect(normalizeItinerary(back2).stops).toBe(2);
  });

  it("id estable: no cambia con el token efímero del proveedor, sí con otro vuelo", () => {
    const a = stableItineraryId(flight({ ignavId: "tok-1", id: "x1" }));
    const b = stableItineraryId(flight({ ignavId: "tok-2", id: "x2" }));
    expect(a).toBe(b);
    expect(a).toMatch(/^ignav-[0-9a-z]{7}$/);
    const other = flight();
    other.outbound = { ...other.outbound, segments: [{ ...other.outbound.segments[0], flightNumber: "9999" }, other.outbound.segments[1]] };
    expect(stableItineraryId(other)).not.toBe(a);
    expect(stableItineraryId({ ...flight(), provider: "gflights" })).not.toBe(a);
  });
});
