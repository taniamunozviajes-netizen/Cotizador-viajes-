/**
 * Proveedor de vuelos SearchApi.io (Google Flights API) — PRECIO DE REFERENCIA.
 * NO reservable. Es la fuente de Google Flights SIN muro anti-bot: fallback pago
 * del híbrido (Opción C) cuando el primario (fli/fast-flights) viene vacío por el
 * muro. Ver PLAN-PISO-PRE-IA-v2.md (Tanda 2).
 *
 * Endpoint (REST, GET):
 *   GET {baseUrl}?engine=google_flights&flight_type=one_way|round_trip
 *       &departure_id&arrival_id&outbound_date&return_date?&currency&gl&hl
 *       &travel_class&adults&children&stops?&api_key=...
 *
 * Respuesta (compatible SerpApi): `best_flights[]` + `other_flights[]`, cada uno
 * con `flights[]` (segmentos), `price`, `total_duration`, `booking_token`
 * (one-way) o `departure_token` (round-trip). Para round-trip, el `price` del
 * primer call ya es el TOTAL ida+vuelta; el tramo de vuelta requeriría un 2º call
 * con `departure_token` — como fuente de REFERENCIA alcanza con el total + la ida.
 */

import { searchApiConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { linkAbort, throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import type {
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "../types";
import { buildGoogleFlightsUrl } from "./gflights";

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Cabina del dominio -> travel_class de Google Flights (1..4). */
const TRAVEL_CLASS: Record<string, number> = {
  economy: 1,
  premium_economy: 2,
  business: 3,
  first: 4,
};

/** "LA 2376" -> { carrier: "LA", number: "2376" }. */
function splitFlightNumber(fn: unknown): { carrier: string; number?: string } {
  const s = String(fn ?? "").trim();
  const m = /^([A-Za-z0-9]{2,3})\s*(\d+)$/.exec(s);
  if (m) return { carrier: m[1].toUpperCase(), number: m[2] };
  return { carrier: "", number: s || undefined };
}

/** "2026-10-22" + "03:55" -> "2026-10-22T03:55:00" (local sin zona). */
function joinDateTime(airport: Record<string, unknown> | undefined): string {
  if (!airport) return "";
  const d = airport.date != null ? String(airport.date) : "";
  const t = airport.time != null ? String(airport.time) : "";
  if (d && t) return `${d}T${t.length === 5 ? `${t}:00` : t}`;
  return d || t || "";
}

function toSegment(s: Record<string, unknown>): FlightSegment {
  const dep = s.departure_airport as Record<string, unknown> | undefined;
  const arr = s.arrival_airport as Record<string, unknown> | undefined;
  const { carrier, number } = splitFlightNumber(s.flight_number);
  const airlineName = s.airline != null ? String(s.airline) : undefined;
  return {
    from: String(dep?.id ?? ""),
    to: String(arr?.id ?? ""),
    departsAt: joinDateTime(dep),
    arrivesAt: joinDateTime(arr),
    carrier: carrier || (airlineName ? airlineName.slice(0, 2).toUpperCase() : ""),
    operatingCarrier: airlineName,
    flightNumber: number,
    aircraft: s.airplane != null ? String(s.airplane) : undefined,
    durationMinutes: num(s.duration),
  };
}

/** Un item de best_flights/other_flights -> tramo de ida (FlightLeg). */
function toLeg(item: Record<string, unknown>): FlightLeg | null {
  const rawSegs = (item.flights ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(rawSegs) || rawSegs.length === 0) return null;
  const segments = rawSegs.map(toSegment);
  const layovers = Array.isArray(item.layovers) ? (item.layovers as unknown[]).length : segments.length - 1;
  return {
    carrier: segments[0]?.carrier || "—",
    durationMinutes: num(item.total_duration) ?? null,
    stops: Math.max(0, layovers),
    segments,
  };
}

/**
 * Normaliza la respuesta de SearchApi (google_flights) a FlightResult[]
 * (provider="searchapi", bookable=false). `price` es el precio de mercado crudo
 * (net); en round-trip es el total ida+vuelta. Ordena por precio ascendente.
 */
export function mapSearchApiItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  const best = (root.best_flights ?? []) as Array<Record<string, unknown>>;
  const other = (root.other_flights ?? []) as Array<Record<string, unknown>>;
  const items = [...(Array.isArray(best) ? best : []), ...(Array.isArray(other) ? other : [])];

  const results: FlightResult[] = [];
  items.forEach((item, idx) => {
    const amount = num(item.price);
    if (!(amount && amount > 0)) return;
    const outbound = toLeg(item);
    if (!outbound) return;
    const ref =
      item.booking_token != null
        ? String(item.booking_token)
        : item.departure_token != null
          ? String(item.departure_token)
          : undefined;
    results.push({
      id: `searchapi-${ref ? ref.slice(0, 24) : `${outbound.carrier}-${params.departureDate}-${idx}`}`,
      provider: "searchapi",
      bookable: false,
      ignavId: "",
      providerRef: ref,
      price: amount,
      currency: String(root.currency ?? params.currency),
      cabinClass: params.cabinClass,
      outbound,
      // Reference: el tramo de vuelta requeriría un 2º call (departure_token).
      inbound: null,
      bookingUrl: buildGoogleFlightsUrl(params),
    });
  });

  return results.sort((a, b) => a.price - b.price);
}

/** Mock determinista (dev sin key). */
function mockSearchApi(params: FlightSearchParams): FlightResult[] {
  const base = 500 + ((params.origin.charCodeAt(0) + params.destination.charCodeAt(0)) % 200);
  return [
    {
      id: `searchapi-mock-${params.departureDate}`,
      provider: "searchapi",
      bookable: false,
      ignavId: "",
      price: base,
      currency: params.currency,
      cabinClass: params.cabinClass,
      outbound: {
        carrier: "LA",
        durationMinutes: 600,
        stops: 0,
        segments: [
          {
            from: params.origin,
            to: params.destination,
            departsAt: `${params.departureDate}T10:00:00`,
            arrivesAt: `${params.departureDate}T20:00:00`,
            carrier: "LA",
          },
        ],
      },
      inbound: null,
      bookingUrl: buildGoogleFlightsUrl(params),
    },
  ];
}

/** Arma la URL de búsqueda de SearchApi para los params dados. */
export function buildSearchApiUrl(params: FlightSearchParams, baseUrl: string, key: string): string {
  const q = new URLSearchParams({
    engine: "google_flights",
    flight_type: params.returnDate ? "round_trip" : "one_way",
    departure_id: params.origin,
    arrival_id: params.destination,
    outbound_date: params.departureDate,
    currency: params.currency,
    gl: (params.market || "us").toLowerCase(),
    hl: "en",
    travel_class: String(TRAVEL_CLASS[params.cabinClass] ?? 1),
    adults: String(Math.max(1, params.adults)),
    api_key: key,
  });
  if (params.returnDate) q.set("return_date", params.returnDate);
  if (params.children > 0) q.set("children", String(params.children));
  // stops de Google: 0=cualquiera, 1=directo, 2=<=1 escala, 3=<=2 escalas.
  if (params.maxStops != null) q.set("stops", String(Math.min(3, params.maxStops + 1)));
  return `${baseUrl}?${q.toString()}`;
}

export const searchApiProvider: FlightProvider = {
  id: "searchapi",
  label: "Google Flights (SearchApi)",
  bookable: false,
  // Referencia (no reservable): búsqueda simple sin muro. El calendario sale de
  // ITA nativo / Travelpayouts, no de acá (price_insights es histórico, no futuro).
  capabilities: {
    priceCalendar: false,
    nativeMatrix: false,
    reservableSearch: false,
    bookingLinks: false,
    posGranularity: "country",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 5,
    costPerCallUsd: 0.001,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = searchApiConfig();
    let mapped: FlightResult[];
    if (cfg.useMock) {
      mapped = mockSearchApi(params);
    } else {
      if (!cfg.key) {
        throw new ApiError("invalid_api_key", "Falta configurar SEARCHAPI_KEY en el server.");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      const unlink = linkAbort(controller, ctx?.signal);
      let res: Response;
      try {
        res = await fetch(buildSearchApiUrl(params, cfg.baseUrl, cfg.key), {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });
      } catch {
        throwIfAborted(ctx?.signal);
        throw new ApiError("network_error", "No se pudo conectar con SearchApi.");
      } finally {
        clearTimeout(timer);
        unlink();
      }
      if (!res.ok) {
        throw new ApiError(
          res.status === 401 ? "invalid_api_key" : res.status === 429 ? "rate_limit" : "searchapi_error",
          `SearchApi respondió ${res.status}`,
          res.status,
        );
      }
      mapped = mapSearchApiItems(await res.json(), params);
    }
    return applyFlightPricing(mapped, false, 0);
  },
};
