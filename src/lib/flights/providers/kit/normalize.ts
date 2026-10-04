import type { CabinClass, FlightLeg, FlightSegment } from "../../types";

export function num(v: unknown, fallback?: number): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const CABIN_MAP: Record<string, CabinClass> = {
  economy: "economy",
  coach: "economy",
  main: "economy",
  premium_economy: "premium_economy",
  premium: "premium_economy",
  business: "business",
  first: "first",
};

export function normalizeCabin(raw?: string | null): CabinClass {
  if (!raw) return "economy";
  const lower = raw.trim().toLowerCase().replace(/[\s-]/g, "_");
  return CABIN_MAP[lower] ?? "economy";
}

export function normalizeSegment(s: Record<string, unknown>): FlightSegment {
  return {
    from: String(s.from ?? s.origin ?? s.departure_airport ?? "").trim().toUpperCase(),
    to: String(s.to ?? s.destination ?? s.arrival_airport ?? "").trim().toUpperCase(),
    departsAt: String(s.departsAt ?? s.departure ?? s.departure_time ?? "").trim(),
    arrivesAt: String(s.arrivesAt ?? s.arrival ?? s.arrival_time ?? "").trim(),
    carrier: String(s.carrier ?? s.marketing_carrier ?? s.airline ?? "").trim().toUpperCase(),
    operatingCarrier: s.operatingCarrier
      ? String(s.operatingCarrier)
      : s.operating_carrier
        ? String(s.operating_carrier)
        : undefined,
    flightNumber:
      s.flightNumber != null
        ? String(s.flightNumber).trim()
        : s.flight_number != null
          ? String(s.flight_number).trim()
          : undefined,
    aircraft: s.aircraft ? String(s.aircraft).trim() : undefined,
    durationMinutes: num(s.durationMinutes ?? s.duration_minutes ?? s.duration),
  };
}

export function normalizeLeg(raw: unknown): FlightLeg | null {
  const leg = raw as Record<string, unknown> | null | undefined;
  if (!leg || !Array.isArray(leg.segments)) return null;
  const segments = (leg.segments as Array<Record<string, unknown>>)
    .map(normalizeSegment)
    // Un segmento sin aeropuertos no sirve; el horario puede faltar en fuentes pobres.
    .filter((s) => s.from && s.to);

  if (segments.length === 0) return null;

  // Origen/destino/horarios NO se duplican a nivel tramo: salen del primer y del
  // último segmento. `FlightLeg` es deliberadamente flaco.
  return {
    carrier: String(leg.carrier ?? segments[0].carrier ?? "—"),
    durationMinutes: num(leg.durationMinutes ?? leg.duration_minutes) ?? null,
    stops: typeof leg.stops === "number" ? leg.stops : Math.max(0, segments.length - 1),
    segments,
  };
}
