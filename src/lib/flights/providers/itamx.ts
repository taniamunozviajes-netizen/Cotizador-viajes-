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

import { itamxConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { linkAbort, throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import { resolveSalesCity } from "../pos";
import type {
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "../types";
import { mockItamxSearch } from "./itamxMock";
import { buildGoogleFlightsUrl } from "./gflights";

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeSegment(s: Record<string, unknown>): FlightSegment {
  return {
    from: String(s.from ?? s.origin ?? s.departure_airport ?? ""),
    to: String(s.to ?? s.destination ?? s.arrival_airport ?? ""),
    departsAt: String(s.departsAt ?? s.departure ?? s.departure_time ?? ""),
    arrivesAt: String(s.arrivesAt ?? s.arrival ?? s.arrival_time ?? ""),
    carrier: String(s.carrier ?? s.marketing_carrier ?? s.airline ?? ""),
    operatingCarrier: s.operatingCarrier
      ? String(s.operatingCarrier)
      : s.operating_carrier
        ? String(s.operating_carrier)
        : undefined,
    flightNumber: s.flightNumber != null ? String(s.flightNumber) : s.flight_number != null ? String(s.flight_number) : undefined,
    aircraft: s.aircraft ? String(s.aircraft) : undefined,
    durationMinutes: num(s.durationMinutes ?? s.duration_minutes ?? s.duration),
  };
}

function normalizeLeg(raw: unknown): FlightLeg | null {
  const leg = raw as Record<string, unknown> | null | undefined;
  if (!leg || !Array.isArray(leg.segments)) return null;
  const segments = (leg.segments as Array<Record<string, unknown>>).map(normalizeSegment);
  if (segments.length === 0) return null;
  return {
    carrier: String(leg.carrier ?? segments[0]?.carrier ?? "—"),
    durationMinutes: num(leg.durationMinutes ?? leg.duration_minutes) ?? null,
    // itamx entrega un solo segmento por tramo con el nº de escalas a nivel tramo;
    // si no viene, se deriva de la cantidad de segmentos.
    stops: typeof leg.stops === "number" ? leg.stops : Math.max(0, segments.length - 1),
    segments,
  };
}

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
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 80_000);
      const unlink = linkAbort(controller, ctx?.signal);
      // POS unificado: override manual (env/panel) o, si no, derivado del market
      // del selector de región. Sin esto ITA cotizaba en POS local (más caro).
      const salesCity = resolveSalesCity(cfg.salesCity, params.market);
      let res: Response;
      try {
        res = await fetch(`${cfg.baseUrl}/search`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildBody(params, salesCity ?? "")),
          cache: "no-store",
          signal: controller.signal,
        });
      } catch {
        throwIfAborted(ctx?.signal);
        throw new ApiError("sidecar_unreachable", "No se pudo conectar con el sidecar de itamx.");
      } finally {
        clearTimeout(timer);
        unlink();
      }
      if (!res.ok) {
        throw new ApiError("itamx_error", `El sidecar de itamx respondió ${res.status}`, res.status);
      }
      mapped = mapItamxItems(await res.json(), params);
    }
    // Referencia: sin markup (solo se completa el breakdown).
    return applyFlightPricing(mapped, false, 0);
  },
};
