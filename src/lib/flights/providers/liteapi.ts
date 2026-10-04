/**
 * Proveedor de vuelos LiteAPI / Nuitée — fuente RESERVABLE (además de Ignav).
 *
 * LiteAPI devuelve la tarifa NETA (con impuestos); se le aplica el markup de
 * vuelos de la agencia, igual que Ignav. La reserva real (prebook/book con el
 * `offerId`) queda como paso futuro — por ahora aporta precio reservable para
 * comparar contra Ignav y cargar en la cotización.
 *
 * Endpoint (verificado contra prod): POST {baseUrl}/flights/rates
 *   body: { legs:[{origin,destination,date,direction}], adults, children, infants,
 *           currency, country, cabinClass, sort }
 *   resp: { data:[{ journeys:[{ cheapestOffer:{offerId,pricing.display.total},
 *           segments:[{originCode,destinationCode,departureTime,arrivalTime,
 *           carrier,flight,duration,direction}] }] }] }
 * Auth: header X-API-Key. La API devuelve CIENTOS de journeys: se cap­ea a
 * `maxResults` (las más baratas).
 */

import { liteApiFlightsConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { httpJson } from "./kit/httpJson";
import { throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { resolveFlightMarkupPercent } from "@/lib/pricing/markup";
import { applyFlightPricing } from "../pricing";
import type {
  BaggageAllowance,
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "../types";
import { mockLiteApiFlights } from "./liteApiFlightsMock";

const CABIN_MAP: Record<string, string> = {
  economy: "ECONOMY",
  premium_economy: "PREMIUM_ECONOMY",
  business: "BUSINESS",
  first: "FIRST",
};

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
}

function normalizeSegment(s: Record<string, unknown>): FlightSegment {
  const carrier = obj(s.carrier);
  const flight = obj(s.flight);
  const duration = obj(s.duration);
  return {
    from: String(s.originCode ?? s.origin ?? ""),
    to: String(s.destinationCode ?? s.destination ?? ""),
    departsAt: String(s.departureTime ?? ""),
    arrivesAt: String(s.arrivalTime ?? ""),
    carrier: String(carrier?.marketingCode ?? carrier?.operatingCode ?? ""),
    operatingCarrier: carrier?.operatingName ? String(carrier.operatingName) : undefined,
    flightNumber:
      flight?.marketingNumber != null
        ? String(flight.marketingNumber)
        : flight?.operatingNumber != null
          ? String(flight.operatingNumber)
          : undefined,
    aircraft: undefined,
    durationMinutes: num(duration?.minutes),
  };
}

/** Construye un FlightLeg desde los segmentos de una dirección. Null si no hay. */
function buildLeg(segs: Array<Record<string, unknown>>, legMinutes?: number): FlightLeg | null {
  if (!segs.length) return null;
  const segments = segs.map(normalizeSegment);
  // Duración del TRAMO: la que informa LiteAPI (`legDurations`, incluye el tiempo
  // de escala). Sumar segmentos la subestimaba en los vuelos con conexión.
  const totalDur =
    legMinutes && legMinutes > 0
      ? legMinutes
      : segs.reduce((sum, s) => sum + (num(obj(s.duration)?.minutes) ?? 0), 0);
  const firstCarrier = obj(segs[0].carrier);
  return {
    carrier: String(firstCarrier?.marketingName ?? firstCarrier?.marketingCode ?? segments[0]?.carrier ?? "—"),
    durationMinutes: totalDur || null,
    stops: Math.max(0, segments.length - 1),
    segments,
  };
}

/** Minutos puerta a puerta de un tramo según `journey.legDurations` (o undefined). */
function legMinutesOf(journey: Record<string, unknown>, direction: "OUTBOUND" | "INBOUND"): number | undefined {
  const list = journey.legDurations;
  if (!Array.isArray(list)) return undefined;
  const hit = (list as Array<Record<string, unknown>>).find(
    (l) => String(l.direction ?? "").toUpperCase() === direction,
  );
  return num(obj(hit?.duration)?.minutes);
}

function normalizeBags(offer: Record<string, unknown>): BaggageAllowance | undefined {
  const bags = obj(offer.baggage);
  if (!bags) return undefined;
  return {
    carryOn: bags.hasCarryOnBag ? 1 : 0,
    checked: bags.hasCheckedBag ? 1 : 0,
  };
}

/**
 * Normaliza la respuesta de LiteAPI /flights/rates a FlightResult[]
 * (provider="liteapi", bookable=true). `price` es el NETO (con impuestos); el
 * markup se aplica después. Ordena por precio ascendente.
 */
export function mapLiteApiItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = obj(raw);
  const data = (root?.data ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(data)) return [];

  const results: FlightResult[] = [];
  let idx = 0;
  for (const itinerary of data) {
    const journeys = (itinerary.journeys ?? []) as Array<Record<string, unknown>>;
    if (!Array.isArray(journeys)) continue;
    for (const jrn of journeys) {
      const offer = obj(jrn.cheapestOffer);
      const display = obj(obj(offer?.pricing)?.display);
      const amount = Number(display?.total ?? 0);
      if (!(amount > 0)) continue;

      const segs = (jrn.segments ?? []) as Array<Record<string, unknown>>;
      if (!Array.isArray(segs) || segs.length === 0) continue;
      const outSegs = segs.filter((s) => String(s.direction ?? "OUTBOUND").toUpperCase() !== "INBOUND");
      const inSegs = segs.filter((s) => String(s.direction).toUpperCase() === "INBOUND");
      const outbound = buildLeg(outSegs.length ? outSegs : segs, legMinutesOf(jrn, "OUTBOUND"));
      if (!outbound) continue;
      const inbound = inSegs.length ? buildLeg(inSegs, legMinutesOf(jrn, "INBOUND")) : null;

      const offerId = offer?.offerId ? String(offer.offerId) : "";
      results.push({
        id: `liteapi-${offerId ? offerId.slice(0, 24) : `${outbound.carrier}-${params.departureDate}-${idx}`}`,
        provider: "liteapi",
        bookable: true,
        ignavId: "",
        providerRef: offerId || undefined,
        price: amount, // NETO (markup se aplica en applyFlightPricing)
        currency: String(display?.currency ?? params.currency),
        cabinClass: params.cabinClass,
        outbound,
        inbound,
        bags: offer ? normalizeBags(offer) : undefined,
        bookingUrl: "",
      });
      idx++;
    }
  }

  return results.sort((a, b) => a.price - b.price);
}

/** Cuerpo del request a LiteAPI /flights/rates. */
function buildBody(params: FlightSearchParams): Record<string, unknown> {
  const legs: Array<Record<string, unknown>> = [
    { origin: params.origin, destination: params.destination, date: params.departureDate, direction: "OUTBOUND" },
  ];
  if (params.returnDate) {
    legs.push({ origin: params.destination, destination: params.origin, date: params.returnDate, direction: "INBOUND" });
  }
  return {
    legs,
    adults: params.adults,
    children: params.children,
    infants: params.infantsInSeat + params.infantsOnLap,
    currency: params.currency,
    country: params.market,
    cabinClass: CABIN_MAP[params.cabinClass] ?? "ECONOMY",
    sort: { sortBy: "price", sortOrder: "asc" },
  };
}

export const liteApiFlightsProvider: FlightProvider = {
  id: "liteapi",
  label: "LiteAPI",
  bookable: true,
  // Capacidades EFECTIVAS (honestas, Fase F0/P8): calendario (loop) y fan-out
  // reservable funcionan. La matriz nativa requiere "matrix enablement" (add-on):
  // hoy devuelve 403 → nativeMatrix EFECTIVO = false. No implementa getBookingLinks
  // (los links de reserva se resuelven por otra vía) → bookingLinks = false.
  capabilities: {
    priceCalendar: true,
    nativeMatrix: false,
    reservableSearch: true,
    bookingLinks: false,
    posGranularity: "country",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 2,
    structures: ["round-trip", "one-way", "multi-city"],
    // La API SÍ soporta matriz nativa; solo falta habilitar el add-on en la cuenta.
    supportedNotEnabled: { nativeMatrix: true },
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = liteApiFlightsConfig();
    let mapped: FlightResult[];
    if (cfg.useMock) {
      mapped = mockLiteApiFlights(params);
    } else {
      if (!cfg.privateKey) {
        throw new ApiError("invalid_api_key", "Falta configurar LITEAPI_PRIVATE_KEY en el server.");
      }
      // La búsqueda de vuelos puede tardar varios segundos; timeout defensivo.
      const raw = await httpJson<unknown>(`${cfg.baseUrl}/flights/rates`, {
        method: "POST",
        headers: { "X-API-Key": cfg.privateKey },
        body: buildBody(params),
        timeoutMs: 60_000,
        signal: ctx?.signal,
        maxRetries: 1,
        provider: "liteapi",
        errorCode: (status) => (status === 401 ? "unauthorized" : status === 429 ? "rate_limit" : "liteapi_error"),
      });
      mapped = mapLiteApiItems(raw, params);
    }
    // Capea a las N más baratas (la API devuelve cientos de journeys).
    const capped = mapped.slice(0, cfg.maxResults);
    return applyFlightPricing(capped, true, resolveFlightMarkupPercent());
  },
};
