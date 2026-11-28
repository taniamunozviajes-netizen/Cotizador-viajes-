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
import { normalizeLeg } from "./kit/normalize";
import { sidecarJson } from "./kit/sidecarJson";
import { throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import type {
  BookingOption,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
} from "../types";
import { mockGflightsSearch } from "./gflightsMock";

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

/**
 * Normaliza la respuesta del sidecar de gflights a FlightResult[]
 * (provider="gflights", bookable=false). `price` es el precio de mercado crudo
 * (net). Ordena por precio ascendente.
 */
/**
 * El sidecar responde HTTP 200 con `{error, blocked?}` cuando Google falla. Vale
 * para búsqueda, calendario y matriz: es una FALLA de la fuente, no "sin datos".
 * `blocked`: Google respondió sin payload tras los reintentos del sidecar (bloqueo);
 * reintentable, cuenta para el breaker y la orquestación cae al fallback.
 */
export function throwIfGflightsFailed(raw: unknown): void {
  const root = raw as Record<string, unknown> | null;
  if (!root?.error) return;
  throw new ApiError(
    root.blocked ? "blocked" : "gflights_error",
    `Error del sidecar de Google Flights: ${String(root.error)}`,
    undefined,
    { providerId: "gflights", retryable: Boolean(root.blocked) },
  );
}

export function mapGflightsItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = raw as Record<string, unknown>;
  throwIfGflightsFailed(root);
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
    market: params.market || "US",
    currency: params.currency || "USD",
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
    // gflights es una HOJA pura: si fli/sidecar falla, lanza. El híbrido (gflights
    // vacío/caído → SearchApi) vive en la orquestación (registry.withReferenceFallback).
    const raw = await sidecarJson<unknown>("gflights", `${cfg.baseUrl}/search`, buildBody(params), {
      timeoutMs: 30_000,
      signal: ctx?.signal,
    });
    const mapped = mapGflightsItems(raw, params);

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

    let data: { options?: Array<Record<string, unknown>> };
    try {
      data = await sidecarJson<{ options?: Array<Record<string, unknown>> }>(
        "gflights",
        `${cfg.baseUrl}/booking-links`,
        { ...buildBody(ctx), ref },
        { timeoutMs: 30_000 },
      );
    } catch {
      return []; // best-effort: la UI cae al deep link
    }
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
