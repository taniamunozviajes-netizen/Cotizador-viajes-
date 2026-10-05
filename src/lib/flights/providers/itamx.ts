/**
 * Proveedor de vuelos itamx (ITA Matrix) — PRECIO DE REFERENCIA (mismo dato que
 * Google Flights). NO reservable.
 *
 * itamx es una herramienta Python; la corremos como sidecar HTTP local y el
 * server le pega por HTTP (patrón igual al de Ignav/LiteAPI). El sidecar expone:
 *
 *   POST {ITAMX_BASE_URL}/search
 *   body: { origin, destination, departureDate, returnDate?, adults, children,
 *           infantsInSeat, infantsOnLap, cabinClass, maxStops?, currency, market }
 *   resp: { itineraries: [ ItamxItinerary ] }   (ver mapItamxItems)
 *
 * El sidecar es quien adapta el JSON crudo de ITA Matrix a este contrato limpio.
 * `mapItamxItems` es tolerante y también acepta algunos nombres de campo crudos
 * de itamx (displayTotal, etc.) como fallback.
 */

import { agencyConfig, itamxConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { normalizeLeg } from "./kit/normalize";
import { sidecarJson } from "./kit/sidecarJson";
import { throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import { resolveSalesCity } from "../pos";
import type {
  FlightProvider,
  FlightResult,
  FlightSearchParams,
} from "../types";
import { mockItamxSearch } from "./itamxMock";
import { buildGoogleFlightsUrl } from "./gflights";

/**
 * Normaliza la respuesta del sidecar de itamx a FlightResult[] (provider="itamx",
 * bookable=false). `price` es el precio de mercado crudo (net). Ordena por precio.
 */
export function mapItamxItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = raw as Record<string, unknown>;
  if (root?.error) {
    throw new ApiError("itamx_error", `Error del sidecar de ITA Matrix: ${String(root.error)}`);
  }
  const list = (root?.itineraries ?? root?.results ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(list)) return [];

  const results: FlightResult[] = [];
  list.forEach((it, idx) => {
    const outbound = normalizeLeg(it.outbound);
    if (!outbound) return;
    const inbound = normalizeLeg(it.inbound);
    const amount = Number(it.price ?? it.displayTotal ?? it.total ?? 0);
    if (!(amount > 0)) return;

    const ref = it.ref != null ? String(it.ref) : it.solutionKey != null ? String(it.solutionKey) : undefined;
    results.push({
      id: `itamx-${ref ?? `${outbound.carrier}-${params.departureDate}-${idx}`}`,
      provider: "itamx",
      bookable: false,
      ignavId: "",
      providerRef: ref,
      price: amount,
      currency: String(it.currency ?? params.currency),
      cabinClass: it.cabinClass ? String(it.cabinClass) : undefined,
      outbound,
      inbound,
      bookingUrl: it.bookingUrl ? String(it.bookingUrl) : buildGoogleFlightsUrl(params),
    });
  });

  return results.sort((a, b) => a.price - b.price);
}

/** Cuerpo del request al sidecar (nombres de campo de nuestro dominio). */
function buildBody(params: FlightSearchParams, salesCity: string): Record<string, unknown> {
  return {
    origin: params.origin,
    destination: params.destination,
    departureDate: params.departureDate,
    returnDate: params.returnDate,
    adults: params.adults,
    children: params.children,
    infantsInSeat: params.infantsInSeat,
    infantsOnLap: params.infantsOnLap,
    cabinClass: params.cabinClass,
    maxStops: params.maxStops ?? undefined,
    market: params.market,
    currency: params.currency,
    // Punto de venta (POS): define la región de tarifas de ITA Matrix.
    salesCity: salesCity || undefined,
  };
}

export const itamxProvider: FlightProvider = {
  id: "itamx",
  label: "ITA Matrix",
  bookable: false,
  // Referencia experta (lenta). Alimenta el calendario por loop; sin matriz nativa.
  capabilities: {
    priceCalendar: true,
    nativeMatrix: false,
    reservableSearch: false,
    bookingLinks: false,
    posGranularity: "city",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 4,
    structures: ["round-trip", "one-way"],
    costPerCallUsd: 0,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = itamxConfig();
    let mapped: FlightResult[];
    if (cfg.useMock) {
      mapped = mockItamxSearch(params);
    } else {
      // ITA Matrix es lento (~25-55s). Timeout defensivo para que un sidecar
      // colgado no bloquee la búsqueda combinada (el agregador tolera el fallo).
      // POS unificado: override manual (env/panel) o, si no, derivado del market
      // del selector de región. Sin esto ITA cotizaba en POS local (más caro).
      const salesCity = resolveSalesCity(cfg.salesCity, params.market, agencyConfig().defaultMarket);
      const raw = await sidecarJson<unknown>("itamx", `${cfg.baseUrl}/search`, buildBody(params, salesCity ?? ""), {
        timeoutMs: 80_000,
        signal: ctx?.signal,
      });
      mapped = mapItamxItems(raw, params);
    }
    // Referencia: sin markup (solo se completa el breakdown).
    return applyFlightPricing(mapped, false, 0);
  },
};
