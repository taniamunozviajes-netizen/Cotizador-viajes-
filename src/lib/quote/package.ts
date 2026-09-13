/**
 * Paquete vuelo+hotel (Fase 2). Combina un `FlightResult` + un `HotelRate` en un
 * `PackageCandidate`: precio total en USD, fechas reconciliadas del vuelo, y un
 * `ScoreCandidate` listo para el motor de scoring (el criterio `hotel` entra al
 * ranking cuando hay hotel).
 *
 * PURO: no toca red ni config. Toma los precios YA normalizados a USD:
 *   - `flight.priceUsd` (lo pone el decorador central `annotate` del registry),
 *   - `hotel.priceUsd`  (lo pone la ruta /api/hotels, server, con la tabla FX).
 * Así el cliente arma paquetes en USD sin necesitar la tabla FX (server-only).
 * Si al hotel le falta USD (moneda sin tasa), el paquete NO lo inventa: deja una
 * `currencyNote` y el total queda solo-vuelo.
 */

import { candidateFromFlight, type HotelLeg } from "@/lib/scoring/adapt";
import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import type { ScoreCandidate } from "@/lib/scoring/types";

/** Fechas con las que se buscó el hotel (viven en el request, no en el HotelRate). */
export interface HotelSearchDates {
  checkIn: string;
  checkOut: string;
}

/** Un paquete vuelo+hotel reconciliado y scoreable, en USD. */
export interface PackageCandidate {
  flight: FlightResult;
  hotel: HotelRate;
  /** Candidato para el motor de scoring (priceUsd = vuelo + hotel si hay USD). */
  scoreCandidate: ScoreCandidate;
  /** Precio total en USD (vuelo + hotel, o solo vuelo si al hotel le faltó FX). */
  totalUsd: number;
  /** Noches del viaje (check-out − check-in). 0 si el vuelo es solo ida. */
  nights: number;
  /** Check-in reconciliado del vuelo (fecha de ida). */
  checkIn: string;
  /** Check-out reconciliado del vuelo (fecha de vuelta), "" si solo ida. */
  checkOut: string;
  /** true si el hotel se buscó con fechas distintas a las del vuelo. */
  dateMismatch: boolean;
  /** Aviso si el hotel no se pudo pasar a USD (no entra al total). */
  currencyNote?: string;
}

/** Días entre dos fechas YYYY-MM-DD (UTC, para conservar el largo del viaje). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/**
 * Fechas de viaje de un vuelo: ida = salida del primer segmento de ida; vuelta =
 * salida del primer segmento de vuelta ("" si solo ida). Es el criterio con el que
 * se reconcilia el hotel (check-in/check-out).
 */
export function flightDates(flight: FlightResult): { start: string; end: string; nights: number } {
  const start = flight.outbound.segments[0]?.departsAt.slice(0, 10) ?? "";
  const end = flight.inbound?.segments[0]?.departsAt.slice(0, 10) ?? "";
  return { start, end, nights: start && end ? daysBetween(start, end) : 0 };
}

/**
 * Arma un paquete vuelo+hotel. Devuelve null si el vuelo no tiene precio comparable
 * en USD (no se puede armar un total). `hotelSearch` son las fechas con las que se
 * buscó el hotel (para detectar `dateMismatch`); null si no se conocen.
 */
export function buildPackage(
  flight: FlightResult,
  hotel: HotelRate,
  hotelSearch: HotelSearchDates | null,
): PackageCandidate | null {
  const hotelUsd = typeof hotel.priceUsd === "number" ? hotel.priceUsd : null;
  const hotelLeg: HotelLeg = { stars: hotel.stars ?? null, priceUsd: hotelUsd };

  // Reusa el adaptador existente: suma vuelo+hotel en USD y arma el ScoreCandidate
  // (con hotelStars/hotelPriceUsd). null si el vuelo no es comparable en USD.
  const scoreCandidate = candidateFromFlight(flight, hotelLeg);
  if (!scoreCandidate) return null;

  // Reconciliar fechas: check-in = ida, check-out = vuelta (si round-trip).
  const { start: checkIn, end: checkOut, nights } = flightDates(flight);

  // El HotelRate NO trae fechas (viven solo en el request): comparamos contra las
  // que informó la búsqueda del hotel para avisar si el hotel es de otras fechas.
  const dateMismatch = Boolean(
    hotelSearch && (hotelSearch.checkIn !== checkIn || hotelSearch.checkOut !== checkOut),
  );

  const currencyNote =
    hotelUsd === null
      ? `No se pudo convertir el hotel (${hotel.price.currency}) a USD; el total muestra solo el vuelo.`
      : undefined;

  return {
    flight,
    hotel,
    scoreCandidate,
    totalUsd: scoreCandidate.priceUsd,
    nights,
    checkIn,
    checkOut,
    dateMismatch,
    currencyNote,
  };
}
