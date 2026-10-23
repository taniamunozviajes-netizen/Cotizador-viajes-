/**
 * Itinerario NORMALIZADO: la fila de un dataset de vuelos (todos los vuelos de un mes,
 * por ejemplo) sobre la que se filtra, ordena y resume sin volver a gastar en
 * proveedores. Es el contrato que va a consumir la herramienta determinista
 * `query_flights` del agente (Fase 2, §13.1 de la auditoría del copiloto).
 *
 * PURO. Cada fila tiene:
 *  - `id` ESTABLE y corto: el mismo producto del mismo proveedor da el mismo id en
 *    otra búsqueda (no depende del token efímero del proveedor). La IA lo cita.
 *  - la duración de CADA escala (aeropuerto + minutos), no solo la cantidad.
 */

import { layoverMinutes } from "./format";
import { flightItineraryKey, productKey } from "./identity";
import type { FlightLeg, FlightResult } from "./types";

export interface Layover {
  /** Aeropuerto de la conexión. */
  airport: string;
  /** Minutos de espera (null si la fuente no informó horarios). */
  minutes: number | null;
  /** Tramo: ida o vuelta. */
  leg: "outbound" | "inbound";
}

export interface NormalizedItinerary {
  /** Id estable (proveedor + producto); ver `stableItineraryId`. */
  id: string;
  /** Id del resultado en pantalla (el de FlightResult, para seleccionarlo). */
  offerId: string;
  /**
   * Hash del itinerario SIN proveedor (vuelos + horarios): el mismo vuelo en ITA, Google
   * e Ignav da el mismo valor. Empareja la referencia con su tarifa reservable.
   */
  itineraryHash: string;
  provider: string;
  bookable: boolean;
  /** Fecha local de salida (YYYY-MM-DD). */
  departureDate: string;
  /** Fecha local de salida de la vuelta, si es ida y vuelta. */
  returnDate: string | null;
  origin: string;
  destination: string;
  priceUsd: number | null;
  /**
   * Escalas POR TRAMO: en ida y vuelta, la mayor entre la ida y la vuelta (1 + 1 = "1 escala"),
   * como las cuentan las aerolíneas y los filtros de los proveedores. El detalle está en `layovers`.
   */
  stops: number;
  durationMinutes: number | null;
  layovers: Layover[];
  /** Escala más larga en minutos; 0 si es directo; null si falta el dato de alguna. */
  longestLayoverMinutes: number | null;
  /** Hora local de salida y llegada de la ida (HH:mm). */
  departureTime: string;
  arrivalTime: string;
  carriers: string[];
  checkedBags: number | null;
}

/** FNV-1a de 32 bits en base 36: corto, determinista y sin dependencias. */
function hash36(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).padStart(7, "0");
}

/**
 * Id estable de un itinerario: proveedor + hash del producto (vuelos, horarios,
 * cabina, equipaje). No usa el `ignavId` ni el token de reserva, que cambian entre
 * búsquedas. Ej. "ignav-0k3x9a1".
 */
export function stableItineraryId(r: FlightResult): string {
  const prov = (r.provider || "x").toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${prov}-${hash36(productKey(r))}`;
}

/** Escalas de un tramo con su duración. */
export function legLayovers(leg: FlightLeg | null | undefined, which: Layover["leg"]): Layover[] {
  if (!leg) return [];
  const out: Layover[] = [];
  for (let i = 0; i < leg.segments.length - 1; i++) {
    out.push({ airport: leg.segments[i].to, minutes: layoverMinutes(leg.segments[i], leg.segments[i + 1]), leg: which });
  }
  // La fuente informó escalas pero no los segmentos: se sabe que hay, no cuánto duran.
  for (let i = out.length; i < (leg.stops ?? 0); i++) out.push({ airport: "", minutes: null, leg: which });
  return out;
}

/**
 * Escala más larga del itinerario (ida y vuelta), en minutos. 0 = directo (no se
 * espera). null = hay alguna escala de la que no se sabe la duración.
 */
export function longestLayoverMinutes(r: FlightResult): number | null {
  const all = [...legLayovers(r.outbound, "outbound"), ...legLayovers(r.inbound, "inbound")];
  if (all.length === 0) return 0;
  if (all.some((l) => l.minutes === null)) return null;
  return Math.max(...all.map((l) => l.minutes as number));
}

function usd(r: FlightResult): number | null {
  if (typeof r.priceUsd === "number") return r.priceUsd;
  const cur = (r.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? r.price : null;
}

const hhmm = (iso: string | undefined) => (iso ?? "").slice(11, 16);

/** Fila normalizada de un resultado de vuelo. */
export function normalizeItinerary(r: FlightResult): NormalizedItinerary {
  const out = r.outbound;
  const first = out.segments[0];
  const last = out.segments[out.segments.length - 1];
  const layovers = [...legLayovers(out, "outbound"), ...legLayovers(r.inbound, "inbound")];
  const durs = [out.durationMinutes, r.inbound?.durationMinutes].filter((d): d is number => typeof d === "number");
  const carriers = [
    ...new Set([...out.segments, ...(r.inbound?.segments ?? [])].map((s) => s.carrier).filter(Boolean)),
  ];
  return {
    id: stableItineraryId(r),
    offerId: r.id,
    itineraryHash: hash36(flightItineraryKey(r)),
    provider: r.provider,
    bookable: r.bookable,
    departureDate: (first?.departsAt ?? "").slice(0, 10),
    returnDate: r.inbound?.segments[0]?.departsAt.slice(0, 10) ?? null,
    origin: first?.from ?? "",
    destination: last?.to ?? "",
    priceUsd: usd(r),
    stops: Math.max(out.stops ?? 0, r.inbound?.stops ?? 0),
    durationMinutes: durs.length ? durs.reduce((a, b) => a + b, 0) : null,
    layovers,
    longestLayoverMinutes: longestLayoverMinutes(r),
    departureTime: hhmm(first?.departsAt),
    arrivalTime: hhmm(last?.arrivesAt),
    carriers,
    checkedBags: r.bags?.checked ?? null,
  };
}
