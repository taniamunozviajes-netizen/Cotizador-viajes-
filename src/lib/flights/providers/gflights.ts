/**
 * Proveedor de vuelos gflights (Google Flights, API INTERNA) — PRECIO DE
 * REFERENCIA. NO reservable.
 *
 * A diferencia de `apify-gflights` (scraper pago), este proveedor pega contra la
 * API interna de Google Flights vía un sidecar HTTP local que envuelve `fli`
 * (punitarani/fli): gratis, más rápido y menos frágil que scrapear HTML. Mismo
 * patrón de sidecar que itamx.
 *
 * El sidecar expone (ver services/gflights-sidecar/):
 *   POST {GFLIGHTS_BASE_URL}/search
 *   body: { origin, destination, departureDate, returnDate?, adults, children,
 *           infantsInSeat, infantsOnLap, cabinClass, maxStops?, currency, market }
 *   resp: { itineraries: [ GflightsItinerary ] }   (ver mapGflightsItems)
 *
 * El sidecar adapta el JSON de fli a este contrato limpio (igual shape que el de
 * itamx, para reusar el mismo tipo de mapper). `mapGflightsItems` es tolerante y
 * acepta también algunos nombres crudos como fallback.
 */

import { gflightsConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { linkAbort, throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import type {
  BookingOption,
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "../types";
import { mockGflightsSearch } from "./gflightsMock";

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Deep link a Google Flights para una búsqueda (ruta + fechas). Abre los
 * resultados ya cargados, donde el vendedor elige la opción de reserva (OTA /
 * aerolínea). Es el "buscador de links de reserva" para itinerarios de
 * referencia: NO es un link de OTA directo (el endpoint de booking de Google
 * rechaza el acceso automatizado desde server — anti-bot), pero replica el paso
 * manual de "abrir en Google Flights y reservar ahí". Usa el formato de query en
 * lenguaje natural, que Google interpreta de forma robusta.
 */
export function buildGoogleFlightsUrl(params: FlightSearchParams): string {
  const parts = [`Flights from ${params.origin} to ${params.destination}`, `on ${params.departureDate}`];
  if (params.returnDate) parts.push(`returning ${params.returnDate}`);
  const cabin =
    params.cabinClass === "premium_economy"
      ? "premium economy"
      : params.cabinClass === "business"
        ? "business"
        : params.cabinClass === "first"
          ? "first class"
          : "";
  if (cabin) parts.push(`in ${cabin}`);
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(parts.join(" "))}`;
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
    flightNumber:
      s.flightNumber != null
        ? String(s.flightNumber)
        : s.flight_number != null
          ? String(s.flight_number)
          : undefined,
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
    // fli entrega los segmentos del tramo; si trae `stops` a nivel tramo se honra,
    // si no se deriva de la cantidad de segmentos.
    stops: typeof leg.stops === "number" ? leg.stops : Math.max(0, segments.length - 1),
    segments,
  };
}

/**
 * Normaliza la respuesta del sidecar de gflights a FlightResult[]
 * (provider="gflights", bookable=false). `price` es el precio de mercado crudo
 * (net). Ordena por precio ascendente.
 */
export function mapGflightsItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = raw as Record<string, unknown>;
  if (root?.error) {
    // `blocked`: Google respondió sin datos tras los reintentos del sidecar (bloqueo
    // blando). Es una FALLA de la fuente (reintentable), no "sin vuelos": así cuenta
    // para el breaker y la orquestación cae al fallback.
    throw new ApiError(
      root.blocked ? "blocked" : "gflights_error",
      `Error del sidecar de Google Flights: ${String(root.error)}`,
      undefined,
      { providerId: "gflights", retryable: Boolean(root.blocked) },
    );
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

    const ref =
      it.ref != null ? String(it.ref) : it.bookingToken != null ? String(it.bookingToken) : undefined;
    results.push({
      id: `gflights-${ref ?? `${outbound.carrier}-${params.departureDate}-${idx}`}`,
      provider: "gflights",
      bookable: false,
      ignavId: "",
      providerRef: ref,
      price: amount,
      currency: String(it.currency ?? params.currency),
      cabinClass: it.cabinClass ? String(it.cabinClass) : undefined,
      outbound,
      inbound,
      // Link de reserva de referencia: si el sidecar trajo uno, se usa; si no, un
      // deep link a Google Flights para abrir esa búsqueda y reservar ahí.
      bookingUrl: it.bookingUrl ? String(it.bookingUrl) : buildGoogleFlightsUrl(params),
    });
  });

  return results.sort((a, b) => a.price - b.price);
}

/** Cuerpo del request al sidecar (nombres de campo de nuestro dominio). */
function buildBody(params: FlightSearchParams): Record<string, unknown> {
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
  };
}

export const gflightsProvider: FlightProvider = {
  id: "gflights",
  label: "Google Flights",
  bookable: false,
  // Referencia (no reservable) con price-graph y matriz nativos, y links de OTA.
  capabilities: {
    priceCalendar: true,
    nativeMatrix: true,
    reservableSearch: false,
    bookingLinks: true,
    posGranularity: "country",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 3,
    structures: ["round-trip", "one-way"],
    costPerCallUsd: 0,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = gflightsConfig();
    if (cfg.useMock) {
      return applyFlightPricing(mockGflightsSearch(params), false, 0);
    }

    // La API interna es rápida (segundos), pero ponemos un timeout defensivo
    // para que un sidecar colgado no bloquee la búsqueda combinada (el
    // agregador tolera el fallo con allSettled).
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    const unlink = linkAbort(controller, ctx?.signal);
    let mapped: FlightResult[];
    try {
      let res: Response;
      try {
        res = await fetch(`${cfg.baseUrl}/search`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildBody(params)),
          cache: "no-store",
          signal: controller.signal,
        });
      } catch {
        throwIfAborted(ctx?.signal);
        throw new ApiError(
          "sidecar_unreachable",
          "No se pudo conectar con el sidecar de Google Flights.",
        );
      } finally {
        clearTimeout(timer);
        unlink();
      }
      if (!res.ok) {
        throw new ApiError(
          res.status === 429 ? "rate_limit" : "gflights_error",
          `El sidecar de Google Flights respondió ${res.status}`,
          res.status,
        );
      }
      mapped = mapGflightsItems(await res.json(), params);
    } catch (err) {
      // fli/sidecar falló. gflights es una HOJA pura: no encadena fallbacks acá.
      // El híbrido (gflights vacío/caído → SearchApi) vive en la orquestación
      // (registry.withReferenceFallback). Ver PLAN-PISO-PRE-IA-v2.md (Tanda 2/3).
      throw err;
    }

    // fli puede responder VACÍO por el muro anti-bot de Google: se devuelve []
    // y la orquestación decide el fallback (SearchApi). Referencia: sin markup.
    return applyFlightPricing(mapped, false, 0);
  },

  /**
   * Resuelve los links de reserva reales (OTA/aerolínea) de un itinerario de
   * Google Flights. Necesita el contexto de búsqueda (`ctx`) para que el sidecar
   * re-ejecute la búsqueda y matchee por `ref` (booking_token). En round-trip
   * devuelve vendedores con URL directa; en one-way Google no los da → []. Si no
   * hay contexto o el sidecar falla, devuelve [] (la UI cae al deep link).
   */
  async getBookingLinks(ref: string, ctx?: FlightSearchParams): Promise<BookingOption[]> {
    const cfg = gflightsConfig();
    if (cfg.useMock || !ctx || !ref) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    let res: Response;
    try {
      res = await fetch(`${cfg.baseUrl}/booking-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...buildBody(ctx), ref }),
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      return []; // best-effort: la UI cae al deep link
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return [];

    const data = (await res.json()) as { options?: Array<Record<string, unknown>> };
    const options = Array.isArray(data.options) ? data.options : [];
    return options
      .filter((o) => o.url)
      .map((o) => ({
        providerName: String(o.providerName ?? ""),
        providerType: String(o.providerType ?? ""),
        fareName: o.fareName ? String(o.fareName) : undefined,
        price: o.price != null ? Number(o.price) : undefined,
        currency: o.currency ? String(o.currency) : undefined,
        url: String(o.url),
      }));
  },
};
