/**
 * Proveedor de vuelos OLA Mayorista (`FlyOla / Amadeus`) vía `services/ola-sidecar`.
 *
 * Características:
 *  - Fuente RESERVABLE (`bookable: true`): el sidecar devuelve `price` = NETO a pagar
 *    a OLA (ya descontada su comisión de agencia del 12 % e impuestos incluidos).
 *  - Se aplica el markup fijo de Travel One en USD (`olaConfig().markupFixedUsd`,
 *    default 250 USD, rango definido por negocio 200–300 USD).
 *  - Solo corre en búsquedas simples (`priceCalendar: false`, `nativeMatrix: false`)
 *    para cuidar la cuenta de agencia y evitar ráfagas de fechas (~13–25 s por consulta).
 *  - La reserva se concreta en el portal de OLA mediante deep link prellenado ("Ver en OLA").
 */

import { olaConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { buildOlaFlightDeepLink } from "@/lib/hotels/deeplinks";
import { resolveFixedMarkupInCurrency } from "@/lib/hotels/providers/ola";
import { applyFixedMarkup } from "@/lib/pricing/markup";
import { throwIfAborted } from "../searchContext";
import type {
  BaggageAllowance,
  BookingOption,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  SearchContext,
} from "../types";
import { normalizeLeg } from "./kit/normalize";
import { sidecarJson } from "./kit/sidecarJson";

const REF_SEP = "||";

function encodeProviderRef(ref: string, bookingUrl: string): string {
  return bookingUrl ? `${ref}${REF_SEP}${bookingUrl}` : ref;
}

function decodeBookingUrlFromRef(providerRef: string): string | null {
  const idx = providerRef.indexOf(REF_SEP);
  if (idx === -1) return null;
  const url = providerRef.slice(idx + REF_SEP.length).trim();
  return url.startsWith("http") ? url : null;
}

function parseBags(raw: unknown): BaggageAllowance | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const b = raw as Record<string, unknown>;
  const carryOn = b.carryOn != null ? Number(b.carryOn) : null;
  const checked = b.checked != null ? Number(b.checked) : null;
  if (carryOn === null && checked === null) return undefined;
  return {
    carryOn: Number.isFinite(carryOn) ? carryOn : null,
    checked: Number.isFinite(checked) ? checked : null,
  };
}

/**
 * Normaliza la respuesta de `POST /flights/search` de `ola-sidecar` a `FlightResult[]`,
 * aplicando el markup fijo en USD sobre el neto agencia de OLA.
 */
export function mapOlaFlightItems(
  raw: unknown,
  params: FlightSearchParams,
  fixedMarkupUsd: number,
  portalUrl = "https://www.ola.com.ar",
): FlightResult[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  if (root.error) {
    throw new ApiError("ola_error", `Error del sidecar de OLA (aéreos): ${String(root.error)}`);
  }

  const list = (root.itineraries ?? root.flights ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(list)) return [];

  const origCode = root.originCode != null ? Number(root.originCode) : null;
  const destCode = root.destinationCode != null ? Number(root.destinationCode) : null;
  const fallbackUrl =
    typeof root.deepLink === "string" && root.deepLink
      ? root.deepLink
      : buildOlaFlightDeepLink({
          portalUrl,
          originCode: origCode,
          destinationCode: destCode,
          departureDate: params.departureDate,
          returnDate: params.returnDate,
          adults: params.adults,
          children: params.children,
          infants: params.infantsInSeat + params.infantsOnLap,
          cabinClass: params.cabinClass,
          usd: true,
        });

  const results: FlightResult[] = [];

  list.forEach((it, idx) => {
    const outbound = normalizeLeg(it.outbound);
    if (!outbound) return;
    const inbound = normalizeLeg(it.inbound);

    const net = Number(it.price ?? it.net ?? 0);
    if (!(net > 0)) return;

    const currency = String(it.currency ?? params.currency ?? "USD").toUpperCase();
    const fixedInCur = resolveFixedMarkupInCurrency(fixedMarkupUsd, currency);
    const breakdown = applyFixedMarkup(net, fixedInCur, currency);

    const bags = parseBags(it.bags);
    const condRaw =
      it.conditions && typeof it.conditions === "object"
        ? (it.conditions as Record<string, unknown>)
        : {};
    const refundable = typeof condRaw.refundable === "boolean" ? condRaw.refundable : null;
    const changeable = typeof condRaw.changeable === "boolean" ? condRaw.changeable : null;

    const bookingUrl =
      typeof it.bookingUrl === "string" && it.bookingUrl ? it.bookingUrl : fallbackUrl;
    const baseRef = String(it.ref ?? `${outbound.carrier}-${params.departureDate}-${idx}`);

    results.push({
      id: `ola-${baseRef}`,
      provider: "ola",
      bookable: true,
      ignavId: "",
      providerRef: encodeProviderRef(baseRef, bookingUrl),
      price: breakdown.gross,
      priceBreakdown: breakdown,
      currency,
      cabinClass: it.cabinClass ? String(it.cabinClass) : params.cabinClass,
      outbound,
      inbound,
      bags,
      conditions: {
        bags,
        refundable,
        changeable,
      },
      bookingUrl,
      kind: "sellable",
      confidence: "estimated",
    });
  });

  return results.sort((a, b) => a.price - b.price);
}

/** Datos mock deterministas de OLA para tests de contrato y desarrollo local. */
export function mockOlaFlightSearch(
  params: FlightSearchParams,
  fixedMarkupUsd: number,
  portalUrl = "https://www.ola.com.ar",
): FlightResult[] {
  const mockPayload = {
    originCode: 281,
    destinationCode: 1038,
    itineraries: [
      {
        ref: `DL101_${params.returnDate ? "DL102" : "ow"}_0`,
        carrier: "DL",
        price: 800.24,
        currency: "USD",
        cabinClass: params.cabinClass,
        bags: { carryOn: 1, checked: 0 },
        conditions: { changeable: true, refundable: false },
        outbound: {
          carrier: "DL",
          durationMinutes: 640,
          stops: 1,
          segments: [
            {
              from: params.origin,
              to: params.destination,
              departsAt: `${params.departureDate}T21:15:00`,
              arrivesAt: `${params.departureDate}T23:55:00`,
              carrier: "DL",
              flightNumber: "101",
              durationMinutes: 640,
            },
          ],
        },
        inbound: params.returnDate
          ? {
              carrier: "DL",
              durationMinutes: 615,
              stops: 1,
              segments: [
                {
                  from: params.destination,
                  to: params.origin,
                  departsAt: `${params.returnDate}T19:30:00`,
                  arrivesAt: `${params.returnDate}T23:45:00`,
                  carrier: "DL",
                  flightNumber: "102",
                  durationMinutes: 615,
                },
              ],
            }
          : null,
      },
      {
        ref: `AR1302_${params.returnDate ? "AR1303" : "ow"}_1`,
        carrier: "AR",
        price: 945.5,
        currency: "USD",
        cabinClass: params.cabinClass,
        bags: { carryOn: 1, checked: 1 },
        conditions: { changeable: true, refundable: false },
        outbound: {
          carrier: "AR",
          durationMinutes: 550,
          stops: 0,
          segments: [
            {
              from: params.origin,
              to: params.destination,
              departsAt: `${params.departureDate}T23:30:00`,
              arrivesAt: `${params.departureDate}T23:59:00`,
              carrier: "AR",
              flightNumber: "1302",
              durationMinutes: 550,
            },
          ],
        },
        inbound: params.returnDate
          ? {
              carrier: "AR",
              durationMinutes: 540,
              stops: 0,
              segments: [
                {
                  from: params.destination,
                  to: params.origin,
                  departsAt: `${params.returnDate}T09:00:00`,
                  arrivesAt: `${params.returnDate}T18:00:00`,
                  carrier: "AR",
                  flightNumber: "1303",
                  durationMinutes: 540,
                },
              ],
            }
          : null,
      },
    ],
  };

  return mapOlaFlightItems(mockPayload, params, fixedMarkupUsd, portalUrl);
}

export const olaProvider: FlightProvider = {
  id: "ola",
  label: "OLA Mayorista",
  bookable: true,
  capabilities: {
    priceCalendar: false,
    nativeMatrix: false,
    reservableSearch: true,
    bookingLinks: true,
    posGranularity: "country",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 3,
    structures: ["round-trip", "one-way"],
    costPerCallUsd: 0,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = olaConfig();
    if (cfg.useMock) {
      return mockOlaFlightSearch(params, cfg.markupFixedUsd, cfg.portalUrl);
    }

    const raw = await sidecarJson<unknown>(
      "ola",
      `${cfg.baseUrl}/flights/search`,
      {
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
        currency: params.currency,
        market: params.market,
      },
      {
        timeoutMs: cfg.timeoutMs,
        signal: ctx?.signal,
      },
    );

    return mapOlaFlightItems(raw, params, cfg.markupFixedUsd, cfg.portalUrl);
  },

  async getBookingLinks(ref: string, ctx?: FlightSearchParams): Promise<BookingOption[]> {
    const cfg = olaConfig();
    const fromRef = decodeBookingUrlFromRef(ref);
    const url =
      fromRef ??
      (ctx
        ? buildOlaFlightDeepLink({
            portalUrl: cfg.portalUrl,
            departureDate: ctx.departureDate,
            returnDate: ctx.returnDate,
            adults: ctx.adults,
            children: ctx.children,
            infants: ctx.infantsInSeat + ctx.infantsOnLap,
            cabinClass: ctx.cabinClass,
            usd: true,
          })
        : `${cfg.portalUrl.replace(/\/+$/, "")}/svs/aereos`);

    return [
      {
        providerName: "Ver en OLA",
        providerType: "mayorista",
        fareName: "FlyOla / Amadeus",
        url,
      },
    ];
  },
};
