/**
 * Constructores puros de deep links "Ver en OLA" para hoteles y aéreos.
 *
 * Abren el portal B2B (`https://www.ola.com.ar/buscar/...`) con la búsqueda ya
 * prellenada para que el vendedor revise disponibilidad o cierre la reserva en
 * su propia sesión del navegador, sin que el cotizador toque el carrito.
 */

import type { CabinClass } from "@/lib/flights/types";

const OLA_CABIN_CODE: Record<CabinClass, string> = {
  economy: "ECO",
  premium_economy: "PRE",
  business: "BUS",
  first: "FIR",
};

export interface OlaHotelDeepLinkInput {
  portalUrl?: string;
  destinationCode?: number | string | null;
  checkIn: string;
  checkOut: string;
  guests: number;
  hotelName?: string;
}

export function buildOlaHotelDeepLink(input: OlaHotelDeepLinkInput): string {
  const base = (input.portalUrl || "https://www.ola.com.ar").replace(/\/+$/, "");
  if (!input.destinationCode) {
    return `${base}/svs/hoteles`;
  }
  const parts = [
    `des=${encodeURIComponent(String(input.destinationCode))}`,
    `dte=${encodeURIComponent(input.checkIn)}.${encodeURIComponent(input.checkOut)}`,
    `pax=${encodeURIComponent(String(Math.max(1, Math.trunc(input.guests))))}`,
  ];
  const cleanName = input.hotelName?.trim();
  if (cleanName) {
    parts.push(`nme=${encodeURIComponent(cleanName)}`, "sf=PRC", "st=ASC");
  }
  return `${base}/buscar/hoteles?${parts.join("&")}`;
}

export interface OlaFlightDeepLinkInput {
  portalUrl?: string;
  originCode?: number | string | null;
  destinationCode?: number | string | null;
  departureDate: string;
  returnDate?: string;
  adults: number;
  children?: number;
  infants?: number;
  cabinClass?: CabinClass;
  usd?: boolean;
}

export function buildOlaFlightDeepLink(input: OlaFlightDeepLinkInput): string {
  const base = (input.portalUrl || "https://www.ola.com.ar").replace(/\/+$/, "");
  if (!input.originCode || !input.destinationCode) {
    return `${base}/svs/aereos`;
  }
  const parts: string[] = [];
  if (!input.returnDate) {
    parts.push("tpo=OW");
  }
  parts.push(
    `des=${encodeURIComponent(String(input.originCode))}.${encodeURIComponent(String(input.destinationCode))}`,
  );
  const dte = input.returnDate
    ? `${encodeURIComponent(input.departureDate)}.${encodeURIComponent(input.returnDate)}`
    : encodeURIComponent(input.departureDate);
  parts.push(`dte=${dte}`);
  const adl = Math.max(1, Math.trunc(input.adults));
  const chd = Math.max(0, Math.trunc(input.children ?? 0));
  const inf = Math.max(0, Math.trunc(input.infants ?? 0));
  parts.push(`pax=${adl}.${chd}.${inf}`);

  const cab = input.cabinClass ? OLA_CABIN_CODE[input.cabinClass] : "ECO";
  if (cab && cab !== "ECO") {
    parts.push(`cab=${encodeURIComponent(cab)}`);
  }
  if (input.usd !== false) {
    parts.push("usd=1");
  }
  return `${base}/buscar/aereos?${parts.join("&")}`;
}
