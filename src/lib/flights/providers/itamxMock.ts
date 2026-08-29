/**
 * Datos de prueba de itamx (ITA Matrix) para desarrollar sin sidecar.
 * Se activan con ITAMX_USE_MOCK=true. Deterministas por ruta+fecha.
 *
 * Producen precios de REFERENCIA (bookable=false), levemente más baratos que el
 * mock de Ignav, para que se note la comparación de mercado en la UI.
 */

import type { FlightResult, FlightSearchParams, FlightSegment } from "../types";

const CARRIERS = [
  { code: "LA", name: "LATAM" },
  { code: "AA", name: "American Airlines" },
  { code: "CM", name: "Copa Airlines" },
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

function buildLeg(
  from: string,
  to: string,
  date: string,
  startHour: number,
  carrier: { code: string; name: string },
  seed: number,
) {
  const dur = 470 + (seed % 120);
  const departsAt = `${date}T${pad(startHour)}:${pad((seed % 6) * 10)}:00`;
  const segments: FlightSegment[] = [
    {
      from,
      to,
      departsAt,
      arrivesAt: addMinutes(departsAt, dur),
      carrier: carrier.code,
      operatingCarrier: carrier.name,
      flightNumber: `${carrier.code}${700 + (seed % 90)}`,
      aircraft: "Boeing 787",
      durationMinutes: dur,
    },
  ];
  return { carrier: carrier.name, durationMinutes: dur, stops: 0, segments };
}

export function mockItamxSearch(params: FlightSearchParams): FlightResult[] {
  const seed = hashString(
    `itamx-${params.origin}-${params.destination}-${params.departureDate}-${params.returnDate ?? ""}`,
  );
  const roundTrip = Boolean(params.returnDate);
  const pax = Math.max(1, params.adults + params.children);
  // Referencia ~8% por debajo del mock de Ignav (para que se vea la diferencia).
  const basePrice = 322 + (seed % 380);

  const results: FlightResult[] = [];
  const count = 2 + (seed % 2);
  for (let i = 0; i < count; i++) {
    const carrier = CARRIERS[(seed + i) % CARRIERS.length];
    const price = Math.round((basePrice + i * 40) * (roundTrip ? 1.9 : 1) * pax);
    if (params.maxPrice != null && price > params.maxPrice) continue;
    const outbound = buildLeg(params.origin, params.destination, params.departureDate, 9 + i, carrier, seed + i);
    const inbound = roundTrip
      ? buildLeg(params.destination, params.origin, params.returnDate!, 19, carrier, seed + i + 5)
      : null;
    const ref = `itamx-${carrier.code}-${params.departureDate}-${i}`;
    results.push({
      id: ref,
      provider: "itamx",
      bookable: false,
      ignavId: "",
      providerRef: ref,
      price,
      currency: params.currency,
      cabinClass: params.cabinClass,
      outbound,
      inbound,
      bookingUrl: "",
    });
  }
  return results.sort((a, b) => a.price - b.price);
}
