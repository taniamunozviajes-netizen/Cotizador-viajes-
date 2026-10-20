/**
 * Guardas deterministas de los argumentos de las tools del copiloto (Fase 2, T2.3).
 * El modelo propone; esto decide si se puede ejecutar. PURO (recibe "hoy").
 *
 *  - IATA: 3 letras. No hay un padrón completo de aeropuertos en la app, así que un
 *    código bien formado pero desconocido NO se rechaza (rompería rutas legítimas
 *    como TUC→AEP): queda como aviso para que el agente lo declare.
 *  - Fechas: la ida no pasó, la vuelta no es anterior a la ida (misma regla que las
 *    rutas, `dateRangeIssues`) y nada más allá del horizonte de venta.
 *  - Pasajeros: 1 a 9 en total, al menos un adulto, un bebé en brazos por adulto.
 *  - Ventana: como máximo 60 días / 60 combinaciones (los topes de las rutas).
 */

import { dateRangeIssues } from "@/lib/flights/request";
import { airportGeo } from "@/lib/flights/airportGeo";
import { AIRPORT_CITY } from "@/lib/quote/researchPool";

export interface GuardResult {
  errors: string[];
  warnings: string[];
}

/** Horizonte de venta de las aerolíneas (~331 días). */
export const MAX_DAYS_AHEAD = 331;
/** Ventana máxima de días de salida (discovery y departureDates admiten 60). */
export const MAX_WINDOW_DAYS = 60;
export const MAX_PAX = 9;

const CITY_CODES = new Set(Object.values(AIRPORT_CITY));

export function isKnownIata(code: string): boolean {
  const c = code.toUpperCase();
  return c in AIRPORT_CITY || CITY_CODES.has(c) || airportGeo(c) !== null;
}

export function checkIata(codes: string[], label: string, out: GuardResult): void {
  if (codes.length === 0) out.errors.push(`Falta ${label}.`);
  for (const c of codes) {
    if (!/^[A-Za-z]{3}$/.test(c)) out.errors.push(`${label}: "${c}" no es un código IATA (3 letras).`);
    else if (!isKnownIata(c)) out.warnings.push(`${label}: ${c.toUpperCase()} no está en el padrón local; verificá que sea el aeropuerto correcto.`);
  }
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export interface DatesInput {
  departureDate: string;
  returnDate?: string;
  /** Ventana de salida hacia adelante (explore_dates). */
  windowDays?: number;
  /** Fechas sueltas de salida (solo ida por días). */
  departureDates?: string[];
}

export function checkDates(d: DatesInput, today: string, out: GuardResult): void {
  const all = d.departureDates?.length ? d.departureDates : [d.departureDate];
  for (const date of [...all, ...(d.returnDate ? [d.returnDate] : [])]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      out.errors.push(`Fecha inválida: "${date}" (YYYY-MM-DD).`);
      return;
    }
  }
  const sorted = [...all].sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const win = d.windowDays ?? (d.departureDates?.length ? daysBetween(first, last) + 1 : undefined);
  for (const i of dateRangeIssues({ departureDate: first, returnDate: d.returnDate }, today, win)) {
    out.errors.push(i.message);
  }
  if (d.departureDates?.length) {
    const past = d.departureDates.filter((x) => x < today);
    // La ventana puede empezar hoy y tener días ya pasados al inicio: se avisa, no se rechaza
    // (dateRangeIssues ya rechazó si TODAS pasaron).
    if (past.length && past.length < d.departureDates.length) out.warnings.push(`${past.length} fecha(s) ya pasaron y se omiten.`);
    if (d.departureDates.length > MAX_WINDOW_DAYS) out.errors.push(`Como máximo ${MAX_WINDOW_DAYS} fechas de salida por búsqueda.`);
  }
  const lastDay = d.returnDate ?? (d.windowDays ? addDays(first, d.windowDays - 1) : last);
  if (daysBetween(today, lastDay) > MAX_DAYS_AHEAD) {
    out.errors.push(`Las aerolíneas venden hasta ~${MAX_DAYS_AHEAD} días adelante; ${lastDay} queda fuera.`);
  }
  if (d.windowDays !== undefined && (d.windowDays < 1 || d.windowDays > MAX_WINDOW_DAYS)) {
    out.errors.push(`La ventana de salida va de 1 a ${MAX_WINDOW_DAYS} días.`);
  }
}

export interface PaxInput {
  adults: number;
  children?: number;
  infantsInSeat?: number;
  infantsOnLap?: number;
}

export function checkPax(p: PaxInput, out: GuardResult): void {
  const total = p.adults + (p.children ?? 0) + (p.infantsInSeat ?? 0) + (p.infantsOnLap ?? 0);
  if (p.adults < 1) out.errors.push("Tiene que viajar al menos un adulto.");
  if (total > MAX_PAX) out.errors.push(`Como máximo ${MAX_PAX} pasajeros por búsqueda (pedido: ${total}).`);
  if ((p.infantsOnLap ?? 0) > p.adults) out.errors.push("Un bebé en brazos por adulto como máximo.");
}

function addDays(iso: string, n: number): string {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export const emptyGuard = (): GuardResult => ({ errors: [], warnings: [] });
