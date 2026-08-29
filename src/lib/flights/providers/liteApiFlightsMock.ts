/**
 * Datos de prueba de vuelos de LiteAPI (bookable) para dev sin key.
 * Se activan con LITEAPI_FLIGHTS_USE_MOCK=true. Deterministas por ruta+fecha.
 *
 * Devuelven el NETO (con impuestos); el markup lo aplica applyFlightPricing.
 * Levemente por debajo del mock de Ignav, para que se vea la comparación entre
 * dos fuentes reservables (gana la más barata en la lista).
 */

import type { FlightResult, FlightSearchParams, FlightSegment } from "../types";

const CARRIERS = [
  { code: "AV", name: "Avianca" },
  { code: "CM", name: "Copa Airlines" },
  { code: "AA", name: "American Airlines" },
];

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function addMinutes(dateTime: string, minutes: number): string {
  const t = Date.parse(dateTime + "Z");
  const d = new Date(t + minutes * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())}:00`;
}

function buildLeg(from: string, to: string, date: string, startHour: number, carrier: { code: string; name: string }, seed: number) {
  const dur = 480 + (seed % 130);
  const departsAt = `${date}T${pad(startHour)}:${pad((seed % 6) * 10)}:00`;
  const segments: FlightSegment[] = [
    {
      from,
      to,
      departsAt,
      arrivesAt: addMinutes(departsAt, dur),
      carrier: carrier.code,
      operatingCarrier: carrier.name,
      flightNumber: `${carrier.code}${1200 + (seed % 90)}`,
      durationMinutes: dur,
    },
  ];
  return { carrier: carrier.name, durationMinutes: dur, stops: 0, segments };
}

export function mockLiteApiFlights(params: FlightSearchParams): FlightResult[] {
  const seed = hashString(
    `liteapi-${params.origin}-${params.destination}-${params.departureDate}-${params.returnDate ?? ""}`,
  );
  const roundTrip = Boolean(params.returnDate);
  const pax = Math.max(1, params.adults + params.children);
  const basePrice = 330 + (seed % 360);

  const results: FlightResult[] = [];
  const count = 2 + (seed % 3);
  for (let i = 0; i < count; i++) {
    const carrier = CARRIERS[(seed + i) % CARRIERS.length];
    const price = Math.round((basePrice + i * 42) * (roundTrip ? 1.9 : 1) * pax);
    if (params.maxPrice != null && price > params.maxPrice) continue;
    const outbound = buildLeg(params.origin, params.destination, params.departureDate, 7 + i, carrier, seed + i);
    const inbound = roundTrip
      ? buildLeg(params.destination, params.origin, params.returnDate!, 20, carrier, seed + i + 4)
      : null;
    const offerId = `mock-offer-${carrier.code}-${params.departureDate}-${i}`;
    results.push({
      id: `liteapi-${offerId}`,
      provider: "liteapi",
      bookable: true,
      ignavId: "",
      providerRef: offerId,
      price, // NETO
      currency: params.currency,
      cabinClass: params.cabinClass,
      outbound,
      inbound,
      bags: { carryOn: 1, checked: 0 },
      bookingUrl: "",
    });
  }
  return results.sort((a, b) => a.price - b.price);
}
