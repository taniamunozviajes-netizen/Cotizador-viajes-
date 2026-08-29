/**
 * Datos de prueba de gflights (Google Flights, API interna) para desarrollar sin
 * sidecar. Se activan con GFLIGHTS_USE_MOCK=true. Deterministas por ruta+fecha.
 *
 * Producen precios de REFERENCIA (bookable=false), en el mismo rango que el mock
 * de itamx pero con una semilla distinta, para que en la UI se vea que son DOS
 * fuentes de referencia independientes (Google Flights vs ITA Matrix) que no
 * siempre coinciden — justo el caso de "reconciliación" del plan.
 */

import type { FlightResult, FlightSearchParams, FlightSegment } from "../types";

const CARRIERS = [
  { code: "LA", name: "LATAM" },
  { code: "AA", name: "American Airlines" },
  { code: "CM", name: "Copa Airlines" },
  { code: "AV", name: "Avianca" },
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
  const dur = 455 + (seed % 140);
  const departsAt = `${date}T${pad(startHour)}:${pad((seed % 6) * 10)}:00`;
  const segments: FlightSegment[] = [
    {
      from,
      to,
      departsAt,
      arrivesAt: addMinutes(departsAt, dur),
      carrier: carrier.code,
      operatingCarrier: carrier.name,
      flightNumber: `${carrier.code}${300 + (seed % 90)}`,
      aircraft: "Airbus A350",
      durationMinutes: dur,
    },
  ];
  return { carrier: carrier.name, durationMinutes: dur, stops: 0, segments };
}

export function mockGflightsSearch(params: FlightSearchParams): FlightResult[] {
  const seed = hashString(
    `gflights-${params.origin}-${params.destination}-${params.departureDate}-${params.returnDate ?? ""}`,
  );
  const roundTrip = Boolean(params.returnDate);
  const pax = Math.max(1, params.adults + params.children);
  // Referencia en rango similar al mock de itamx pero con seed propia: a veces
  // sale más barata, a veces más cara (comparación de mercado realista).
  const basePrice = 315 + (seed % 395);

  const results: FlightResult[] = [];
  const count = 2 + (seed % 3);
  for (let i = 0; i < count; i++) {
    const carrier = CARRIERS[(seed + i) % CARRIERS.length];
    const price = Math.round((basePrice + i * 45) * (roundTrip ? 1.9 : 1) * pax);
    if (params.maxPrice != null && price > params.maxPrice) continue;
    const outbound = buildLeg(params.origin, params.destination, params.departureDate, 8 + i, carrier, seed + i);
    const inbound = roundTrip
      ? buildLeg(params.destination, params.origin, params.returnDate!, 18, carrier, seed + i + 7)
      : null;
    const ref = `gflights-${carrier.code}-${params.departureDate}-${i}`;
    results.push({
      id: ref,
      provider: "gflights",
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
