/**
 * Módulo centralizado de identidad de vuelos en 4 capas (Fase F1).
 *
 *   flightKey    = normCarrier + normNumber + fecha_local_de_salida
 *                  → "el mismo vuelo"
 *   itineraryKey = flightKey[] ordenados + endpoints de cada segmento
 *                  → "el mismo itinerario" (PROVIDER-AGNÓSTICO)
 *   productKey   = itineraryKey + cabina + condiciones (equipaje, cambios)
 *                  → "la misma tarifa/producto"
 *   offerKey     = productKey + provider + market + pos + currency + providerRef
 *                  → "la misma oferta reservable puntual"
 */

import type { FlightLeg, FlightResult, FlightSegment } from "./types";
import type { PointOfSale } from "./provenance";

/** Normaliza el código IATA/ICAO de la aerolínea (2-3 chars, mayúsculas). */
export function normalizeCarrier(carrier?: string | null): string {
  if (!carrier) return "XX";
  return carrier.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Normaliza el número de vuelo (sin ceros a la izquierda ni letras del carrier). */
export function normalizeFlightNumber(num?: string | number | null): string {
  if (num == null) return "0";
  const str = String(num).trim();
  // Quitar prefijo de aerolínea si viene pegado (ej. "AA915" -> "915")
  const digits = str.replace(/^[A-Za-z]+/, "").replace(/^0+/, "");
  return digits || "0";
}

/** Normaliza la fecha y hora a precisión de minuto local/ISO (YYYY-MM-DDTHH:mm). */
export function normalizeInstant(instant?: string | null): string {
  if (!instant) return "";
  // Si viene ISO completo (ej. 2026-11-10T10:00:00.000Z), cortamos a minuto YYYY-MM-DDTHH:mm
  return instant.slice(0, 16);
}

/**
 * flightKey: identifica un vuelo físico específico (aerolínea + número + origen + salida).
 */
export function flightKey(seg: FlightSegment): string {
  const carrier = normalizeCarrier(seg.carrier);
  const number = normalizeFlightNumber(seg.flightNumber);
  const from = (seg.from || "").trim().toUpperCase();
  const to = (seg.to || "").trim().toUpperCase();
  const dep = normalizeInstant(seg.departsAt);
  return `${carrier}${number}@${from}->${to}@${dep}`;
}

/**
 * Firma de un tramo (leg): concatenación de los flightKey de sus segmentos.
 */
export function legKey(leg: FlightLeg | null | undefined): string {
  if (!leg || !leg.segments || leg.segments.length === 0) return "-";
  return leg.segments.map(flightKey).join(">");
}

/**
 * itineraryKey: identifica el itinerario completo (ida + vuelta) de forma PROVIDER-AGNÓSTICA.
 * El mismo vuelo de Ignav, ITA o Google Flights produce el MISMO itineraryKey.
 */
export function itineraryKey(outbound: FlightLeg, inbound?: FlightLeg | null): string {
  return `${legKey(outbound)}|${legKey(inbound)}`;
}

/** Genera el itineraryKey a partir de un FlightResult. */
export function flightItineraryKey(flight: FlightResult): string {
  return itineraryKey(flight.outbound, flight.inbound);
}

/**
 * productKey: itinerario + cabina + condiciones de equipaje y flexibilidad.
 * Dos ofertas del mismo itinerario con distinta franquicia de equipaje NO son el mismo producto.
 */
export function productKey(flight: FlightResult): string {
  const itin = flightItineraryKey(flight);
  const cabin = (flight.cabinClass || "economy").trim().toLowerCase();
  const bags = flight.bags
    ? `c${flight.bags.carryOn ? 1 : 0}h${flight.bags.checked ?? 0}`
    : "b0";
  const selfTransfer = flight.requiresSelfTransfer ? "st" : "nost";
  return `${itin}#c:${cabin}#${bags}#${selfTransfer}`;
}

/**
 * offerKey: oferta puntual ofrecida por un proveedor en un mercado y moneda específica.
 */
export function offerKey(
  flight: FlightResult,
  market?: string,
  pos?: PointOfSale,
): string {
  const prod = productKey(flight);
  const prov = (flight.provider || "").toLowerCase();
  const mkt = (market || flight.provenance?.market || "AR").toUpperCase();
  const posKey = pos?.salesCity ? `city:${pos.salesCity}` : `cntry:${pos?.country || mkt}`;
  const cur = (flight.currency || "USD").toUpperCase();
  const ref = flight.providerRef || flight.ignavId || "";
  return `${prod}#prov:${prov}#mkt:${mkt}#pos:${posKey}#cur:${cur}#ref:${ref}`;
}

/** ¿Comparten el mismo itinerario físico? (Provider-agnóstico) */
export function isSameItinerary(a: FlightResult, b: FlightResult): boolean {
  return flightItineraryKey(a) === flightItineraryKey(b);
}

/** ¿Son exactamente el mismo producto/tarifa? (Mismo itinerario, cabina y condiciones) */
export function isSameProduct(a: FlightResult, b: FlightResult): boolean {
  return productKey(a) === productKey(b);
}
