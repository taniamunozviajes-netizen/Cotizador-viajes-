/**
 * Datos de prueba de Apify (Google Flights) para desarrollar sin token.
 * Se activan con APIFY_USE_MOCK=true. Deterministas por ruta+fecha.
 * Precio de REFERENCIA (bookable=false).
 */

import type { FlightResult, FlightSearchParams, FlightSegment } from "../types";

const CARRIERS = [
  { code: "AV", name: "Avianca" },
  { code: "AR", name: "Aerolíneas Argentinas" },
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

export function mockApifySearch(params: FlightSearchParams): FlightResult[] {
  const seed = hashString(
    `apify-${params.origin}-${params.destination}-${params.departureDate}-${params.returnDate ?? ""}`,
  );
  const pax = Math.max(1, params.adults + params.children);
  const basePrice = 330 + (seed % 400);

  const results: FlightResult[] = [];
  const count = 2 + (seed % 2);
  for (let i = 0; i < count; i++) {
    const carrier = CARRIERS[(seed + i) % CARRIERS.length];
    const price = Math.round((basePrice + i * 55) * (params.returnDate ? 1.9 : 1) * pax);
    if (params.maxPrice != null && price > params.maxPrice) continue;
    const dur = 500 + (seed % 120);
    const departsAt = `${params.departureDate}T${pad(7 + i)}:15:00`;
    const segments: FlightSegment[] = [
      {
        from: params.origin,
        to: params.destination,
        departsAt,
        arrivesAt: addMinutes(departsAt, dur),
        carrier: carrier.code,
        operatingCarrier: carrier.name,
        flightNumber: `${carrier.code}${100 + (seed % 90)}`,
        aircraft: "Airbus A330",
        durationMinutes: dur,
      },
    ];
    const ref = `apify-${carrier.code}-${params.departureDate}-${i}`;
    results.push({
      id: ref,
      provider: "apify-gflights",
      bookable: false,
      ignavId: "",
      providerRef: ref,
      price,
      currency: params.currency,
      cabinClass: params.cabinClass,
      outbound: { carrier: carrier.name, durationMinutes: dur, stops: 0, segments },
      inbound: null,
      bookingUrl: "",
    });
  }
  return results.sort((a, b) => a.price - b.price);
}
