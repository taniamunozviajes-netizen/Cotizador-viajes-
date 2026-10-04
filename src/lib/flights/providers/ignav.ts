/**
 * Proveedor de vuelos Ignav — la ÚNICA fuente reservable (emite boletos).
 *
 * Envuelve el `ignavClient` existente en la interfaz `FlightProvider` y le aplica
 * el markup de vuelos de la agencia (Ignav devuelve la tarifa neta).
 */

import { resolveFlightMarkupPercent } from "@/lib/pricing/markup";
import { ignavClient } from "../client";
import { applyFlightPricing } from "../pricing";
import type { BookingOption, FlightProvider, FlightSearchParams, SearchContext } from "../types";

export const ignavProvider: FlightProvider = {
  id: "ignav",
  label: "Ignav",
  bookable: true,
  // Sin calendario/matriz nativos: alimenta ambos por fan-out (loop) reservable.
  capabilities: {
    priceCalendar: true,
    nativeMatrix: false,
    reservableSearch: true,
    bookingLinks: true,
    verifyPrice: true,
    costPerCallUsd: 0.002,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext) {
    const results = await ignavClient.search(params, ctx);
    return applyFlightPricing(results, true, resolveFlightMarkupPercent());
  },

  getBookingLinks(ref: string): Promise<BookingOption[]> {
    return ignavClient.getBookingLinks(ref);
  },
};
