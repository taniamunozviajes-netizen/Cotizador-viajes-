/**
 * flights_client — integración con Ignav (https://ignav.com).
 *
 * - Corre SOLO en el server (usa la API key).
 * - Soporta modo mock (IGNAV_USE_MOCK=true) para dev sin gastar requests.
 *
 * Endpoints REST reales (verificados contra el OpenAPI de Ignav):
 *   POST /api/fares/one-way     (OneWayRequest)
 *   POST /api/fares/round-trip  (RoundTripRequest)
 *   POST /api/fares/booking-links { ignav_id }
 *   GET  /api/airports?q=&limit= (autocomplete de aeropuertos)
 * Auth: header X-Api-Key. El entorno (sandbox/prod) lo determina la API key.
 *
 * El request soporta: adults/children/infants_in_seat/infants_on_lap, cabin_class,
 * max_stops, max_price, allow_self_transfer, airlines_include/exclude, market.
 * La respuesta trae por segmento: flight_number, aircraft, operating_carrier_name,
 * timezones y tiempos local/utc, duración, y el equipaje (bags) por itinerario.
 */

import { ignavConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { httpJson } from "./providers/kit/httpJson";
import { throwIfAborted } from "./searchContext";
import type { SearchContext } from "./types";
import { mockBookingLinks, mockFlightSearch } from "./mock";
import type {
  BaggageAllowance,
  BookingOption,
  FlightLeg,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
  FlightsClient,
} from "./types";

/** Ignav tarda 4-21 s en responder; el agregador corta a los 30 s. */
const IGNAV_SEARCH_TIMEOUT_MS = 28_000;
const IGNAV_LINKS_TIMEOUT_MS = 20_000;
/** Un reintento es otra búsqueda paga: uno solo, y solo ante red / 5xx / 429. */
const IGNAV_MAX_RETRIES = 1;

/** Opciones comunes de transporte para Ignav. */
function ignavHttp(apiKey: string) {
  return {
    method: "POST" as const,
    headers: { "X-Api-Key": apiKey },
    maxRetries: IGNAV_MAX_RETRIES,
    provider: "ignav",
    errorCode: ignavErrorCode,
  };
}

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeSegment(s: Record<string, unknown>): FlightSegment {
  return {
    from: String(s.departure_airport ?? s.from ?? ""),
    to: String(s.arrival_airport ?? s.to ?? ""),
    departsAt: String(s.departure_time_local ?? s.departure_time_utc ?? ""),
    arrivesAt: String(s.arrival_time_local ?? s.arrival_time_utc ?? ""),
    carrier: String(s.marketing_carrier_code ?? ""),
    operatingCarrier: s.operating_carrier_name ? String(s.operating_carrier_name) : undefined,
    flightNumber: s.flight_number != null ? String(s.flight_number) : undefined,
    aircraft: s.aircraft ? String(s.aircraft) : undefined,
    durationMinutes: num(s.duration_minutes),
  };
}

/** Normaliza un LegModel de Ignav a nuestro FlightLeg. Devuelve null si no hay tramo. */
function normalizeLeg(raw: unknown): FlightLeg | null {
  const leg = raw as Record<string, unknown> | null | undefined;
  if (!leg || !Array.isArray(leg.segments)) return null;
  const segments = (leg.segments as Array<Record<string, unknown>>).map(normalizeSegment);
  if (segments.length === 0) return null;
  return {
    carrier: String(leg.carrier ?? segments[0]?.carrier ?? "—"),
    durationMinutes: num(leg.duration_minutes) ?? null,
    stops: Math.max(0, segments.length - 1),
    segments,
  };
}

function normalizeBags(raw: unknown): BaggageAllowance | undefined {
  const b = raw as Record<string, unknown> | null | undefined;
  if (!b || typeof b !== "object") return undefined;
  return {
    carryOn: b.carry_on != null ? num(b.carry_on) ?? null : null,
    checked: b.checked != null ? num(b.checked) ?? null : null,
  };
}

/**
 * Normaliza la respuesta de Ignav (one-way o round-trip) a FlightResult[].
 * Shape real (ItineraryModel): { itineraries: [{ price:{amount,currency},
 * outbound:LegModel, inbound?:LegModel, cabin_class, bags, requires_self_transfer,
 * ignav_id }] }.
 */
export function parseIgnavResponse(
  raw: unknown,
  params: FlightSearchParams,
): FlightResult[] {
  const root = raw as Record<string, unknown>;
  const itineraries = (root?.itineraries ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(itineraries)) return [];

  const results: FlightResult[] = [];
  itineraries.forEach((it, idx) => {
    const price = it.price as Record<string, unknown> | undefined;
    const outbound = normalizeLeg(it.outbound);
    if (!outbound) return; // sin tramo de ida no hay itinerario válido
    const inbound = normalizeLeg(it.inbound);
    const amount = Number(price?.amount ?? 0);
    if (amount <= 0) return;

    const ignavId = String(it.ignav_id ?? "");
    results.push({
      id: String(it.ignav_id ?? `${outbound.carrier}-${params.departureDate}-${idx}`),
      provider: "ignav",
      bookable: true,
      ignavId,
      providerRef: ignavId || undefined,
      price: amount,
      currency: String(price?.currency ?? params.currency),
      cabinClass: it.cabin_class ? String(it.cabin_class) : undefined,
      outbound,
      inbound,
      bags: normalizeBags(it.bags),
      requiresSelfTransfer:
        typeof it.requires_self_transfer === "boolean" ? it.requires_self_transfer : undefined,
      bookingUrl: "",
    });
  });

  return results.sort((a, b) => a.price - b.price);
}

/**
 * Código de error propio de Ignav (`{error:{code}}` o `{code}`). Si el cuerpo no
 * lo trae, `httpJson` usa el genérico por status (rate_limit, unauthorized, …).
 */
function ignavErrorCode(_status: number, bodyText: string): string | undefined {
  try {
    const body = JSON.parse(bodyText) as Record<string, unknown>;
    const err = body.error as Record<string, unknown> | undefined;
    const code = err?.code ?? body.code;
    return code != null ? String(code) : undefined;
  } catch {
    return undefined;
  }
}

function missingKey(): ApiError {
  return new ApiError("invalid_api_key", "Falta configurar IGNAV_API_KEY en el server.", undefined, {
    providerId: "ignav",
  });
}

/** Arma el cuerpo del request con todos los parámetros soportados por Ignav. */
function buildRequestBody(params: FlightSearchParams): Record<string, unknown> {
  const body: Record<string, unknown> = {
    origin: params.origin,
    destination: params.destination,
    departure_date: params.departureDate,
    adults: params.adults,
    children: params.children,
    infants_in_seat: params.infantsInSeat,
    infants_on_lap: params.infantsOnLap,
    cabin_class: params.cabinClass,
    market: params.market,
  };
  if (params.returnDate) body.return_date = params.returnDate;
  if (params.maxStops != null) body.max_stops = params.maxStops;
  if (params.maxPrice != null) body.max_price = params.maxPrice;
  if (typeof params.allowSelfTransfer === "boolean")
    body.allow_self_transfer = params.allowSelfTransfer;
  return body;
}

export const ignavClient: FlightsClient = {
  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = ignavConfig();
    if (cfg.useMock) return mockFlightSearch(params);
    if (!cfg.apiKey) throw missingKey();

    const path = params.returnDate ? "/fares/round-trip" : "/fares/one-way";
    const raw = await httpJson<unknown>(`${cfg.baseUrl}${path}`, {
      ...ignavHttp(cfg.apiKey),
      body: buildRequestBody(params),
      timeoutMs: IGNAV_SEARCH_TIMEOUT_MS,
      signal: ctx?.signal,
    });
    return parseIgnavResponse(raw, params);
  },

  async getBookingLinks(ignavId: string): Promise<BookingOption[]> {
    const cfg = ignavConfig();
    if (cfg.useMock) return mockBookingLinks(ignavId);
    if (!cfg.apiKey) throw missingKey();

    const data = await httpJson<Record<string, unknown>>(`${cfg.baseUrl}/fares/booking-links`, {
      ...ignavHttp(cfg.apiKey),
      body: { ignav_id: ignavId },
      timeoutMs: IGNAV_LINKS_TIMEOUT_MS,
    });
    const options = (data.booking_options ?? []) as Array<Record<string, unknown>>;
    const links: BookingOption[] = [];
    for (const opt of Array.isArray(options) ? options : []) {
      for (const link of (opt.links ?? []) as Array<Record<string, unknown>>) {
        if (!link.url) continue;
        const price = link.price as Record<string, unknown> | undefined;
        links.push({
          providerName: String(link.provider_name ?? ""),
          providerType: String(link.provider_type ?? ""),
          fareName: link.fare_name ? String(link.fare_name) : undefined,
          price: price?.amount != null ? Number(price.amount) : undefined,
          currency: price?.currency ? String(price.currency) : undefined,
          url: String(link.url),
        });
      }
    }
    return links.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  },
};
