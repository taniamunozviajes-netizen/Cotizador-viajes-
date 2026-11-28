/**
 * Tipos y parámetros puros de verificación de vuelos (F2/F7-UI).
 *
 * Desacoplado de los proveedores del servidor (registry) para que el cliente
 * y los módulos de cotización (reprice.ts) puedan construir los parámetros de
 * verificación sin incluir dependencias de Node.js (fs, env, etc.).
 */

import type { FlightResult, FlightSearchParams } from "./types";
import type { Pax } from "@/lib/quote/v2/types";
import type { PointOfSale } from "./provenance";

export interface VerifyRequest {
  offer: FlightResult;
  pax: Pax;
  market?: string;
  requestId?: string;
}

export interface VerifyOutcome {
  status: "confirmed" | "changed" | "gone" | "unverifiable";
  offer: FlightResult | null;
  previousUsd: number;
  currentUsd: number | null;
  deltaUsd: number | null;
  verifiedAt: string;
  against: { provider: string; market: string; pos: PointOfSale } | null;
  reason?: "no-verify-capability" | "provider-error" | "timeout" | "budget";
}

/** Extrae orígenes y destinos de un tramo. */
function legEndpoints(leg: FlightResult["outbound"]): { from: string; to: string } {
  if (!leg?.segments?.length) return { from: "", to: "" };
  const from = leg.segments[0]?.from ?? "";
  const to = leg.segments[leg.segments.length - 1]?.to ?? "";
  return { from, to };
}

/** Construye los parámetros acotados (flex=0) para re-cotizar la oferta. */
export function buildVerifySearchParams(
  offer: FlightResult,
  pax: Pax,
  market?: string,
  requestId?: string,
): FlightSearchParams | null {
  if (!offer?.outbound?.segments?.length) return null;
  const out = legEndpoints(offer.outbound);
  const start = offer.outbound.segments[0]?.departsAt?.slice(0, 10);
  const end = offer.inbound?.segments?.[0]?.departsAt
    ? offer.inbound.segments[0].departsAt.slice(0, 10)
    : undefined;

  if (!out.from || !out.to || !start) return null;

  const targetMarket = market || offer.provenance?.market || "US";

  return {
    origin: out.from,
    destination: out.to,
    departureDate: start,
    returnDate: end,
    adults: pax.adults,
    children: pax.children,
    infantsInSeat: pax.infantsInSeat,
    infantsOnLap: pax.infantsOnLap,
    cabinClass: (offer.cabinClass as FlightSearchParams["cabinClass"]) || "economy",
    market: targetMarket,
    currency: offer.currency || "USD",
    requestId,
  };
}
