/**
 * LiteAPI vuelos contra respuestas REALES (producción, EZE-MIA, grabadas el
 * 2026-10-04 y recortadas a 6 journeys). Fija la forma que lee el mapper.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mapLiteApiItems } from "./liteapi";
import type { FlightSearchParams } from "../types";

const fixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", `${name}.json`), "utf8"));

const roundTrip = fixture("liteapi-flights-round-trip");
const oneWay = fixture("liteapi-flights-one-way");

const base: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-12-10",
  adults: 2,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: null,
  market: "US",
  currency: "USD",
};
const rt: FlightSearchParams = { ...base, returnDate: "2026-12-18" };

describe("mapLiteApiItems — fixtures reales", () => {
  it("round-trip: lee todos los journeys, ordenados por precio, con ida y vuelta", () => {
    const out = mapLiteApiItems(roundTrip, rt);
    expect(out).toHaveLength(roundTrip.data[0].journeys.length);
    const prices = out.map((r) => r.price);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    for (const r of out) {
      expect(r.provider).toBe("liteapi");
      expect(r.bookable).toBe(true);
      expect(r.price).toBeGreaterThan(0);
      expect(r.currency).toBe("USD");
      expect(r.providerRef).toBeTruthy();
      expect(r.outbound.segments[0].from).toBe("EZE");
      expect(r.outbound.segments.at(-1)!.to).toBe("MIA");
      expect(r.inbound?.segments[0].from).toBe("MIA");
      expect(r.inbound?.segments.at(-1)!.to).toBe("EZE");
    }
    expect(out).toMatchSnapshot();
  });

  it("one-way: sin tramo de vuelta", () => {
    const out = mapLiteApiItems(oneWay, base);
    expect(out).toHaveLength(oneWay.data[0].journeys.length);
    expect(out.every((r) => !r.inbound)).toBe(true);
    expect(out).toMatchSnapshot();
  });

  it("la duración del tramo incluye la escala (legDurations), no solo los segmentos", () => {
    const journey = roundTrip.data[0].journeys[0];
    const inboundLeg = journey.legDurations.find((l: { direction: string }) => l.direction === "INBOUND");
    const inboundSegs = journey.segments.filter((s: { direction: string }) => s.direction === "INBOUND");
    const sumSegs = inboundSegs.reduce((n: number, s: { duration: { minutes: number } }) => n + s.duration.minutes, 0);
    // el fixture tiene una vuelta con conexión: puerta a puerta > suma de vuelos
    expect(inboundSegs.length).toBeGreaterThan(1);
    expect(inboundLeg.duration.minutes).toBeGreaterThan(sumSegs);

    const offerId = String(journey.cheapestOffer.offerId);
    const mapped = mapLiteApiItems(roundTrip, rt).find((r) => r.providerRef === offerId)!;
    expect(mapped.inbound!.durationMinutes).toBe(inboundLeg.duration.minutes);
    expect(mapped.inbound!.stops).toBe(inboundSegs.length - 1);
  });

  it("sin legDurations cae a la suma de segmentos (respuestas viejas / mock)", () => {
    const journey = { ...roundTrip.data[0].journeys[0], legDurations: undefined };
    const [r] = mapLiteApiItems({ data: [{ journeys: [journey] }] }, rt);
    const outSegs = journey.segments.filter((s: { direction: string }) => s.direction === "OUTBOUND");
    expect(r.outbound.durationMinutes).toBe(
      outSegs.reduce((n: number, s: { duration: { minutes: number } }) => n + s.duration.minutes, 0),
    );
  });

  it("equipaje: toma lo incluido en la oferta más barata", () => {
    const [r] = mapLiteApiItems(roundTrip, rt);
    expect(r.bags).toEqual({ carryOn: 1, checked: 0 });
  });
});
