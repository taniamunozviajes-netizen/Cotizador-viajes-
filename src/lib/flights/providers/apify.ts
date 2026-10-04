/**
 * Proveedor de vuelos Apify (Google Flights scraper) — PRECIO DE REFERENCIA.
 * NO reservable. Scraping pago (~$1/1k). Segunda opinión frente a itamx.
 *
 * Se llama al actor por REST síncrono (bloquea hasta terminar y devuelve los
 * items del dataset):
 *   POST https://api.apify.com/v2/acts/<ACTOR>/run-sync-get-dataset-items?token=…
 *
 * La salida del actor son itinerarios con CLAVES PLANAS (price-usd, carrier-code,
 * duration-minutes, segments-{n}-…). `mapApifyItems` las normaliza y es tolerante
 * con variantes de nombres.
 */

import { apifyConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import type {
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "../types";
import { mockApifySearch } from "./apifyMock";
import { buildGoogleFlightsUrl } from "./gflights";

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Lee la primera clave presente entre varias candidatas. */
function pick(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] != null && obj[k] !== "") return obj[k];
  }
  return undefined;
}

/** Combina fecha ("2026-09-01") + hora ("22:10") en un ISO local sin zona. */
function joinDateTime(date: unknown, time: unknown): string {
  const d = date != null ? String(date) : "";
  const t = time != null ? String(time) : "";
  if (d && t) return `${d}T${t.length === 5 ? `${t}:00` : t}`;
  return d || t || "";
}

/** Normaliza un datetime combinado ("2026-09-15T20:45") a ISO con segundos. */
function isoDateTime(v: unknown): string {
  const s = v != null ? String(v) : "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return `${s}:00`;
  return s;
}

/** Código de aerolínea derivado del nº de vuelo ("AA900" -> "AA"). */
function codeFromFlightNo(v: unknown): string {
  const m = /^([A-Za-z]{1,3})\s*\d/.exec(v != null ? String(v) : "");
  return m ? m[1].toUpperCase() : "";
}

/**
 * Reconstruye los segmentos de un itinerario Apify. El actor real (memo23) usa
 * claves `from-code`/`to-code`, `depart`/`arrive` (ISO ya armado) y `airline`
 * (nombre). Soportamos esas y, como fallback, las variantes viejas
 * (`departure-airport-code`, `departure-date`+`departure-time`, `carrier-code`).
 * `itemCarrier` es el código a nivel itinerario, usado si el segmento no lo trae.
 */
function buildSegment(get: (k: string) => unknown, itemCarrier: string): FlightSegment {
  const fn = get("flight-number");
  const departsAt =
    get("depart") != null
      ? isoDateTime(get("depart"))
      : joinDateTime(get("departure-date") ?? get("depart-date"), get("departure-time") ?? get("depart-time")) ||
        String(get("departsAt") ?? get("departure") ?? "");
  const arrivesAt =
    get("arrive") != null
      ? isoDateTime(get("arrive"))
      : joinDateTime(get("arrival-date") ?? get("arrive-date"), get("arrival-time") ?? get("arrive-time")) ||
        String(get("arrivesAt") ?? get("arrival") ?? "");
  // Código de aerolínea: el explícito del segmento, o el derivado del nº de vuelo,
  // o el del itinerario. (`airline` del actor es el NOMBRE, no el código.)
  const carrier =
    String(get("carrier-code") ?? get("airline-code") ?? "") || codeFromFlightNo(fn) || itemCarrier;
  const opName = get("airline") ?? get("carrier-name") ?? get("airline-name");
  return {
    from: String(get("from-code") ?? get("departure-airport-code") ?? get("from") ?? get("origin") ?? ""),
    to: String(get("to-code") ?? get("arrival-airport-code") ?? get("to") ?? get("destination") ?? ""),
    departsAt,
    arrivesAt,
    carrier,
    operatingCarrier: opName != null ? String(opName) : undefined,
    flightNumber: fn != null ? String(fn) : undefined,
    aircraft: (get("aircraft") ?? get("aircraft-model")) != null ? String(get("aircraft") ?? get("aircraft-model")) : undefined,
    durationMinutes: num(get("duration-minutes")),
  };
}

/**
 * Reconstruye los segmentos de un itinerario Apify. Soporta un array `segments` o
 * claves planas `segments-{n}-<campo>` (el formato del actor memo23).
 */
function extractSegments(item: Record<string, unknown>): FlightSegment[] {
  const itemCarrier = String(pick(item, "carrier-code", "airline-code") ?? "");

  if (Array.isArray(item.segments)) {
    return (item.segments as Array<Record<string, unknown>>).map((s) =>
      buildSegment((k) => s[k], itemCarrier),
    );
  }

  const indices = new Set<number>();
  for (const key of Object.keys(item)) {
    const m = /^segments-(\d+)-/.exec(key);
    if (m) indices.add(Number(m[1]));
  }
  return [...indices]
    .sort((a, b) => a - b)
    .map((n) => buildSegment((k) => item[`segments-${n}-${k}`], itemCarrier));
}

/**
 * Normaliza la salida del actor de Apify a FlightResult[] (provider="apify-gflights",
 * bookable=false). `price` es el precio de mercado crudo (net). Ordena por precio.
 *
 * NOTA (benchmark): para round-trip no siempre se puede separar ida/vuelta de las
 * claves planas; se representan todos los segmentos como tramo de ida. Suficiente
 * para comparar precio de mercado (la fuente no es reservable).
 */
export function mapApifyItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const items = (Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.items ?? []) as Array<
    Record<string, unknown>
  >;
  if (!Array.isArray(items)) return [];

  const results: FlightResult[] = [];
  items.forEach((item, idx) => {
    const amount = Number(pick(item, "price-usd", "price", "total-price") ?? 0);
    if (!(amount > 0)) return;

    const segments = extractSegments(item);
    const carrier = String(pick(item, "carrier-name", "carrier-code", "airline") ?? segments[0]?.carrier ?? "—");
    const durationMinutes = num(pick(item, "duration-minutes")) ?? null;
    const stops = num(pick(item, "stops")) ?? Math.max(0, segments.length - 1);

    const outbound: FlightLeg =
      segments.length > 0
        ? { carrier, durationMinutes, stops: Math.max(0, segments.length - 1), segments }
        : {
            // Fallback: un único segmento sintético con los datos de cabecera.
            carrier,
            durationMinutes,
            stops,
            segments: [
              {
                from: params.origin,
                to: params.destination,
                departsAt: joinDateTime(pick(item, "depart-date", "departure-date"), pick(item, "depart-time", "departure-time")),
                arrivesAt: joinDateTime(pick(item, "arrive-date", "arrival-date"), pick(item, "arrive-time", "arrival-time")),
                carrier: String(pick(item, "carrier-code", "airline") ?? ""),
                durationMinutes: durationMinutes ?? undefined,
              },
            ],
          };

    const ref = pick(item, "booking-token", "bookingToken");
    const bookingUrl =
      (pick(item, "booking-url", "bookingUrl") as string) || buildGoogleFlightsUrl(params);

    results.push({
      id: `apify-${ref ?? `${carrier}-${params.departureDate}-${idx}`}`,
      provider: "apify-gflights",
      bookable: false,
      ignavId: "",
      providerRef: ref != null ? String(ref) : undefined,
      price: amount,
      currency: String(pick(item, "currency") ?? params.currency),
      cabinClass: pick(item, "cabin-class", "cabinClass") ? String(pick(item, "cabin-class", "cabinClass")) : undefined,
      outbound,
      inbound: null,
      bookingUrl,
    });
  });

  return results.sort((a, b) => a.price - b.price);
}

/** Input del actor de Apify. */
function buildInput(params: FlightSearchParams): Record<string, unknown> {
  const input: Record<string, unknown> = {
    origin: params.origin,
    destination: params.destination,
    departDate: params.departureDate,
    adults: params.adults,
    children: params.children,
    infantsInSeat: params.infantsInSeat,
    infantsOnLap: params.infantsOnLap,
    cabinClass: params.cabinClass,
    currency: params.currency,
    market: params.market,
    maxItems: 30,
    resolveBookingOptions: false,
  };
  if (params.returnDate) input.returnDate = params.returnDate;
  if (params.maxStops != null) input.maxStops = params.maxStops;
  if (params.maxPrice != null) input.maxPrice = params.maxPrice;
  return input;
}

export const apifyGoogleFlightsProvider: FlightProvider = {
  id: "apify-gflights",
  label: "Google Flights (Apify)",
  bookable: false,
  // Solo búsqueda simple (fallback de gflights): sin calendario/matriz propios.
  capabilities: {
    priceCalendar: false,
    nativeMatrix: false,
    reservableSearch: false,
    bookingLinks: false,
    posGranularity: "country",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 7,
    costPerCallUsd: 0.001,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = apifyConfig();
    let mapped: FlightResult[];
    if (cfg.useMock) {
      mapped = mockApifySearch(params);
    } else {
      if (!cfg.token) {
        throw new ApiError("invalid_api_key", "Falta configurar APIFY_TOKEN en el server.");
      }
      const url = `https://api.apify.com/v2/acts/${encodeURIComponent(cfg.actor)}/run-sync-get-dataset-items?token=${encodeURIComponent(cfg.token)}`;
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildInput(params)),
          cache: "no-store",
          signal: ctx?.signal,
        });
      } catch {
        throwIfAborted(ctx?.signal);
        throw new ApiError("network_error", "No se pudo conectar con Apify.");
      }
      if (!res.ok) {
        throw new ApiError(res.status === 402 ? "insufficient_credit" : "apify_error", `Apify respondió ${res.status}`, res.status);
      }
      mapped = mapApifyItems(await res.json(), params);
    }
    return applyFlightPricing(mapped, false, 0);
  },
};
