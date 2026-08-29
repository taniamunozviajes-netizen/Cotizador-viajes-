/**
 * Datos de prueba para desarrollar la UI sin gastar requests pagos de Ignav.
 * Se activan con IGNAV_USE_MOCK=true. Deterministas según ruta+fecha.
 */

import type {
  BookingOption,
  FlightLeg,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "./types";

const CARRIERS: Array<{ code: string; name: string }> = [
  { code: "AA", name: "American Airlines" },
  { code: "LA", name: "LATAM" },
  { code: "CM", name: "Copa Airlines" },
  { code: "AR", name: "Aerolíneas Argentinas" },
  { code: "AV", name: "Avianca" },
];
const AIRCRAFT = ["Boeing 787", "Airbus A320", "Boeing 737", "Airbus A330"];
const HUBS = ["PTY", "BOG", "LIM", "GRU"];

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

/** Suma minutos a "YYYY-MM-DDTHH:MM:00" y devuelve el mismo formato. */
function addMinutes(dateTime: string, minutes: number): string {
  const t = Date.parse(dateTime + "Z");
  const d = new Date(t + minutes * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())}:00`;
}

/** Construye un tramo (leg) mock con 1 o 2 segmentos según las escalas. */
function buildLeg(
  from: string,
  to: string,
  date: string,
  startHour: number,
  carrier: { code: string; name: string },
  stops: number,
  seed: number,
): FlightLeg {
  const segments: FlightSegment[] = [];
  const legStart = `${date}T${pad(startHour)}:${pad((seed % 6) * 10)}:00`;

  if (stops === 0) {
    const dur = 480 + (seed % 120);
    segments.push({
      from,
      to,
      departsAt: legStart,
      arrivesAt: addMinutes(legStart, dur),
      carrier: carrier.code,
      operatingCarrier: carrier.name,
      flightNumber: `${carrier.code}${900 + (seed % 90)}`,
      aircraft: AIRCRAFT[seed % AIRCRAFT.length],
      durationMinutes: dur,
    });
  } else {
    const hub = HUBS[seed % HUBS.length];
    const dur1 = 240 + (seed % 90);
    const layover = 90 + (seed % 120);
    const dur2 = 210 + (seed % 90);
    const seg1Arr = addMinutes(legStart, dur1);
    const seg2Dep = addMinutes(seg1Arr, layover);
    segments.push({
      from,
      to: hub,
      departsAt: legStart,
      arrivesAt: seg1Arr,
      carrier: carrier.code,
      operatingCarrier: carrier.name,
      flightNumber: `${carrier.code}${900 + (seed % 90)}`,
      aircraft: AIRCRAFT[seed % AIRCRAFT.length],
      durationMinutes: dur1,
    });
    segments.push({
      from: hub,
      to,
      departsAt: seg2Dep,
      arrivesAt: addMinutes(seg2Dep, dur2),
      carrier: carrier.code,
      operatingCarrier: carrier.name,
      flightNumber: `${carrier.code}${910 + (seed % 80)}`,
      aircraft: AIRCRAFT[(seed + 1) % AIRCRAFT.length],
      durationMinutes: dur2,
    });
  }

  const total = Date.parse(segments[segments.length - 1].arrivesAt + "Z") - Date.parse(legStart + "Z");
  return {
    carrier: carrier.name,
    durationMinutes: Math.round(total / 60000),
    stops,
    segments,
  };
}

export function mockFlightSearch(params: FlightSearchParams): FlightResult[] {
  const seed = hashString(
    `${params.origin}-${params.destination}-${params.departureDate}-${params.returnDate ?? ""}`,
  );
  const roundTrip = Boolean(params.returnDate);
  const pax = Math.max(1, params.adults + params.children);
  const basePrice = 350 + (seed % 400);

  const results: FlightResult[] = [];
  const optionsCount = 3 + (seed % 3);

  for (let i = 0; i < optionsCount; i++) {
    const carrier = CARRIERS[(seed + i) % CARRIERS.length];
    const stops = i === 0 ? 0 : (seed + i) % 2;
    // respetar filtro de escalas del mock
    if (params.maxStops != null && stops > params.maxStops) continue;
    const price = Math.round((basePrice + i * 45 + stops * 30) * (roundTrip ? 1.9 : 1) * pax);
    if (params.maxPrice != null && price > params.maxPrice) continue;

    const outbound = buildLeg(
      params.origin,
      params.destination,
      params.departureDate,
      8 + i,
      carrier,
      stops,
      seed + i,
    );
    const inbound = roundTrip
      ? buildLeg(params.destination, params.origin, params.returnDate!, 18, carrier, stops, seed + i + 3)
      : null;

    const mockId = `mock-${carrier.code}-${params.departureDate}-${i}`;
    results.push({
      id: mockId,
      provider: "ignav",
      bookable: true,
      ignavId: mockId,
      providerRef: mockId,
      price,
      currency: params.currency,
      cabinClass: params.cabinClass,
      outbound,
      inbound,
      bags: { carryOn: 1, checked: stops === 0 ? 1 : 0 },
      requiresSelfTransfer: stops > 0 && i === optionsCount - 1,
      bookingUrl: "",
    });
  }

  return results.sort((a, b) => a.price - b.price);
}

/** Links de reserva mock (varias opciones) para un ignavId. */
export function mockBookingLinks(ignavId: string): BookingOption[] {
  const code = ignavId.split("-")[1] ?? "XX";
  return [
    {
      providerName: "Aerolínea",
      providerType: "airline",
      fareName: "Economy",
      price: undefined,
      currency: "USD",
      url: `https://example-airline.com/book?ref=${encodeURIComponent(ignavId)}`,
    },
    {
      providerName: "Agencia Online",
      providerType: "ota",
      fareName: "Economy Basic",
      price: undefined,
      currency: "USD",
      url: `https://example-ota.com/book?ref=${encodeURIComponent(ignavId)}&c=${code}`,
    },
  ];
}
