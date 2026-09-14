/**
 * Re-cotizar un ítem: volver a buscar EL MISMO itinerario u hotel y actualizar el
 * neto. PURO: arma el cuerpo del pedido para los endpoints existentes
 * (`/api/flights`, `/api/hotels`) y decide qué resultado es "el mismo". La red la
 * hace el controlador.
 *
 * "El mismo" es estricto a propósito: un vuelo con otro número u otro horario NO es
 * el mismo producto que vio el cliente. Si ya no aparece, el ítem queda `stale`
 * (con su precio viejo a la vista) y el vendedor decide.
 */

import type { FlightLeg, FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import { legEndpoints } from "@/lib/flights/format";
import { itemFromFlight, itemFromHotel } from "./items";
import type { Pax, QuoteActionV2, QuoteItem } from "./types";

/** Firma de un tramo: aerolínea + número + salida de cada segmento. */
function legSignature(leg: FlightLeg | null): string {
  if (!leg) return "-";
  return leg.segments
    .map((s) => `${s.carrier}${s.flightNumber ?? ""}@${s.from}${s.departsAt.slice(0, 16)}`)
    .join(">");
}

/** Firma del itinerario completo (ida + vuelta). */
export function flightSignature(f: FlightResult): string {
  return `${legSignature(f.outbound)}|${legSignature(f.inbound)}`;
}

/** El mismo itinerario entre los candidatos (prefiere el mismo proveedor), o null. */
export function matchFlight(original: FlightResult, candidates: FlightResult[]): FlightResult | null {
  const sig = flightSignature(original);
  const same = candidates.filter((c) => flightSignature(c) === sig);
  return same.find((c) => c.provider === original.provider) ?? same[0] ?? null;
}

/**
 * La misma tarifa: mismo id; si el proveedor rotó el id de tarifa, mismo hotel y
 * misma habitación. Otro tipo de habitación no cuenta.
 */
export function matchHotel(original: HotelRate, candidates: HotelRate[]): HotelRate | null {
  return (
    candidates.find((c) => c.id === original.id) ??
    candidates.find(
      (c) => c.hotelId === original.hotelId && (c.roomName ?? "") === (original.roomName ?? ""),
    ) ??
    null
  );
}

/** ¿Se puede re-cotizar? Vuelos reservables con snapshot; hoteles con su búsqueda. */
export function canReprice(item: QuoteItem): boolean {
  if (item.kind === "flight") return Boolean(item.ref?.flight?.bookable);
  if (item.kind === "hotel") return Boolean(item.ref?.hotel && item.ref.hotelQuery);
  return false;
}

/** Cuerpo para `/api/flights` que vuelve a buscar exactamente ese itinerario. */
export function flightRepriceBody(item: QuoteItem, pax: Pax) {
  const f = item.ref?.flight;
  if (!f) return null;
  const out = legEndpoints(f.outbound);
  const start = f.outbound.segments[0]?.departsAt.slice(0, 10);
  const end = f.inbound?.segments[0]?.departsAt.slice(0, 10);
  if (!out.from || !out.to || !start) return null;
  return {
    origins: out.from,
    destinations: out.to,
    departureDate: start,
    returnDate: end || undefined,
    flexOutDays: 0,
    flexReturnDays: 0,
    adults: pax.adults,
    children: pax.children,
    infantsInSeat: pax.infantsInSeat,
    infantsOnLap: pax.infantsOnLap,
    cabinClass: f.cabinClass ?? "economy",
    providers: [f.provider],
  };
}

/** Cuerpo para `/api/hotels` con la búsqueda original de la tarifa. */
export function hotelRepriceBody(item: QuoteItem) {
  const q = item.ref?.hotelQuery;
  return q ? { ...q } : null;
}

export interface RepriceOutcome {
  action: Extract<QuoteActionV2, { type: "REPRICE_ITEM" }>;
  /** Diferencia de neto (nuevo − anterior), 0 si quedó vencido. */
  deltaUsd: number;
  found: boolean;
}

/**
 * Resultado de re-cotizar: el neto nuevo (calculado igual que al agregar) o `stale`
 * si el itinerario / la tarifa ya no está.
 */
export function repriceOutcome(
  item: QuoteItem,
  match: FlightResult | HotelRate | null,
  opts: { pax: Pax; optionId: string; optionMarkup: number; now: string },
): RepriceOutcome {
  if (!match) {
    return {
      found: false,
      deltaUsd: 0,
      action: {
        type: "REPRICE_ITEM",
        itemId: item.id,
        netUsd: item.netUsd,
        pricedAt: opts.now,
        status: "stale",
        optionId: opts.optionId,
      },
    };
  }
  const fresh =
    item.kind === "flight"
      ? itemFromFlight(match as FlightResult, { pax: opts.pax, optionMarkup: opts.optionMarkup, now: opts.now })
      : itemFromHotel(match as HotelRate, {
          search: item.ref?.hotelQuery ?? null,
          optionMarkup: opts.optionMarkup,
          now: opts.now,
        });
  return {
    found: true,
    deltaUsd: Math.round((fresh.netUsd - item.netUsd) * 100) / 100,
    action: {
      type: "REPRICE_ITEM",
      itemId: item.id,
      netUsd: fresh.netUsd,
      pricedAt: opts.now,
      status: fresh.status,
      optionId: opts.optionId,
    },
  };
}
