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

const DOW_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const DOW_FULL = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const MONTHS_SHORT = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const MONTHS_FULL = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

/** "Jue 14 Nov" a partir de un ISO o YYYY-MM-DD. */
export function flightDateLabel(iso: string): string {
  const dstr = dateOnly(iso);
  if (!dstr || !/^\d{4}-\d{2}-\d{2}$/.test(dstr)) return "";
  const [y, m, d] = dstr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DOW_SHORT[dow]} ${d} ${MONTHS_SHORT[m - 1]}`;
}

/** "Jueves 14 de Noviembre" a partir de un ISO o YYYY-MM-DD. */
export function flightFullDateLabel(iso: string): string {
  const dstr = dateOnly(iso);
  if (!dstr || !/^\d{4}-\d{2}-\d{2}$/.test(dstr)) return "";
  const [y, m, d] = dstr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DOW_FULL[dow]} ${d} de ${MONTHS_FULL[m - 1]}`;
}

/** Cantidad de noches entre fecha de salida y regreso. */
export function nightsCount(depIso: string, retIso?: string | null): number | null {
  if (!retIso) return null;
  const dep = dateOnly(depIso);
  const ret = dateOnly(retIso);
  if (!dep || !ret) return null;
  const a = Date.parse(`${dep}T00:00:00Z`);
  const b = Date.parse(`${ret}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  const diff = Math.round((b - a) / 86_400_000);
  return diff >= 0 ? diff : null;
}

/** Números de vuelo concatenados de un tramo, ej. "AR 1302" o "AA 900 · AA 1120". */
export function flightNumbers(leg: FlightLeg): string {
  const nums: string[] = [];
  for (const s of leg.segments) {
    if (s.flightNumber) {
      const code = s.carrier ? `${s.carrier} ` : "";
      nums.push(`${code}${s.flightNumber}`.trim());
    }
  }
  return nums.join(" · ");
}

/** Aeronaves de un tramo, ej. "Boeing 787-8". */
export function aircraftTypes(leg: FlightLeg): string {
  const crafts = Array.from(new Set(leg.segments.map((s) => s.aircraft).filter(Boolean)));
  return crafts.join(" · ");
}

/** Origen y destino final de un tramo. */
export function legEndpoints(leg: FlightLeg): { from: string; to: string } {
  return {
    from: leg.segments[0]?.from ?? "",
    to: leg.segments[leg.segments.length - 1]?.to ?? "",
  };
}
