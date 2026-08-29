/**
 * Helpers de formato para mostrar vuelos (duración, horarios, escalas).
 * Funciones puras y testeables — sin dependencias de React.
 */

import type { FlightLeg, FlightSegment } from "./types";

/** "8h 30m" a partir de minutos. */
export function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/** "13:10" a partir de un ISO local "YYYY-MM-DDTHH:MM:SS". */
export function timeHM(iso: string): string {
  if (!iso) return "—";
  const t = iso.split("T")[1] ?? "";
  return t.slice(0, 5);
}

/** "YYYY-MM-DD" a partir de un ISO. */
export function dateOnly(iso: string): string {
  return (iso || "").split("T")[0] ?? "";
}

/**
 * Diferencia en días (calendario) entre la fecha base y la fecha de una hora ISO.
 * Sirve para mostrar "+1" cuando la llegada es al día siguiente (como ITA Matrix).
 */
export function dayOffset(baseDate: string, iso: string): number {
  const a = Date.parse(`${baseDate}T00:00:00Z`);
  const b = Date.parse(`${dateOnly(iso)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

/** Minutos de escala entre dos segmentos consecutivos. */
export function layoverMinutes(prev: FlightSegment, next: FlightSegment): number | null {
  const a = Date.parse(`${prev.arrivesAt}Z`);
  const b = Date.parse(`${next.departsAt}Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.round((b - a) / 60000));
}

/** Aeropuertos de escala de un tramo (los intermedios), ej. ["PTY"]. */
export function connectionAirports(leg: FlightLeg): string[] {
  const stops: string[] = [];
  for (let i = 0; i < leg.segments.length - 1; i++) {
    stops.push(leg.segments[i].to);
  }
  return stops;
}

/** Etiqueta de escalas: "Directo", "1 escala", "2 escalas". */
export function stopsLabel(stops: number): string {
  if (stops === 0) return "Directo";
  return `${stops} ${stops === 1 ? "escala" : "escalas"}`;
}

/** Origen y destino final de un tramo. */
export function legEndpoints(leg: FlightLeg): { from: string; to: string } {
  return {
    from: leg.segments[0]?.from ?? "",
    to: leg.segments[leg.segments.length - 1]?.to ?? "",
  };
}
