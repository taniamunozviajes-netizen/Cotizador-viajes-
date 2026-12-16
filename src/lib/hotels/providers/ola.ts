/**
 * Proveedor de hoteles OLA Mayorista (`Ola Click`) vía `services/ola-sidecar`.
 *
 * Regla de negocio de Travel One:
 *  - Base = NETO AGENCIA de OLA (`net`), no el PVP sugerido (+16,3 %).
 *  - Se aplica un markup fijo en USD (`olaConfig().markupFixedUsd`, default 250 USD,
 *    rango definido por negocio 200–300 USD).
 *  - Se conservan `suggestedSale` (venta sugerida por OLA) e impuestos discriminados
 *    (`ivaAgency`, `managementFee`, `rg5617`, `destinationTaxes`) por separado.
 */

import { olaConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { sidecarJson } from "@/lib/flights/providers/kit/sidecarJson";
import { throwIfAborted } from "@/lib/flights/searchContext";
import { convertToUsd, getFxTable } from "@/lib/pricing/fx";
import { buildOlaHotelDeepLink } from "../deeplinks";
import { applyFixedMarkup } from "../markup";
import type {
  HotelProvider,
  HotelRate,
  HotelSearchContext,
  HotelSearchParams,
  HotelTaxBreakdown,
} from "../types";

function optNum(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Convierte el markup fijo en USD a la moneda de la tarifa si OLA devolviera ARS/EUR. */
export function resolveFixedMarkupInCurrency(fixedUsd: number, currency: string): number {
  const cur = (currency || "USD").toUpperCase();
  if (cur === "USD") return fixedUsd;
  const fx = convertToUsd(getFxTable(), 1, cur);
  if (fx.rate && fx.rate > 0) {
    return Math.round((fixedUsd / fx.rate) * 100) / 100;
  }
  return fixedUsd;
}

/** Normaliza la respuesta de `POST /hotels/search` de `ola-sidecar` a `HotelRate[]`. */
export function mapOlaHotelItems(
  raw: unknown,
  params: HotelSearchParams,
  fixedMarkupUsd: number,
  portalUrl = "https://www.ola.com.ar",
): HotelRate[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  if (root.error) {
    throw new ApiError("ola_error", `Error del sidecar de OLA (hoteles): ${String(root.error)}`);
  }

  const list = (root.hotels ?? root.rates ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(list)) return [];

  const destCode = optNum(root.destinationCode);
  const fallbackDeepLink =
    typeof root.deepLink === "string" && root.deepLink
      ? root.deepLink
      : buildOlaHotelDeepLink({
          portalUrl,
          destinationCode: destCode,
          checkIn: params.checkIn,
          checkOut: params.checkOut,
          guests: params.guests,
        });

  const results: HotelRate[] = [];

  list.forEach((h, idx) => {
    const net = Number(h.net ?? 0);
    if (!(net > 0)) return;

    const hotelName = String(h.hotelName ?? h.name ?? "").trim();
    if (!hotelName) return;

    const currency = String(h.currency ?? params.currency ?? "USD").toUpperCase();
    const fixedInCur = resolveFixedMarkupInCurrency(fixedMarkupUsd, currency);
    const price = applyFixedMarkup(net, fixedInCur, currency);

    const rawTaxes = (h.taxes ?? {}) as Record<string, unknown>;
    const taxes: HotelTaxBreakdown = {
      ivaAgency: optNum(rawTaxes.ivaAgency),
      ivaPassenger: optNum(rawTaxes.ivaPassenger),
      managementFee: optNum(rawTaxes.managementFee),
      totalPayableToProvider: optNum(rawTaxes.totalPayableToOla ?? rawTaxes.totalPayableToProvider),
      rg5617: optNum(rawTaxes.rg5617),
      destinationTaxes: optNum(rawTaxes.destinationTaxes),
    };

    const hotelId = String(h.hotelId ?? `ola-h-${idx}`);
    const id = String(h.id ?? `${hotelId}-${idx}`);
    const starsNum = optNum(h.stars);

    const bookingUrl =
      typeof h.bookingUrl === "string" && h.bookingUrl
        ? h.bookingUrl
        : destCode
          ? buildOlaHotelDeepLink({
              portalUrl,
              destinationCode: destCode,
              checkIn: params.checkIn,
              checkOut: params.checkOut,
              guests: params.guests,
              hotelName,
            })
          : fallbackDeepLink;

    results.push({
      id,
      provider: "ola",
      hotelId,
      hotelName,
      address: h.address ? String(h.address) : undefined,
      zone: h.zone ? String(h.zone) : undefined,
      stars: starsNum != null && starsNum > 0 ? starsNum : undefined,
      city: h.zone ? `${params.destination} (${String(h.zone)})` : params.destination,
      roomName: h.roomName ? String(h.roomName) : undefined,
      mealPlan: h.mealPlan ? String(h.mealPlan) : undefined,
      price,
      suggestedSale: optNum(h.suggestedSale) ?? undefined,
      taxes,
      refundable: typeof h.refundable === "boolean" ? h.refundable : undefined,
      onRequest: typeof h.onRequest === "boolean" ? h.onRequest : undefined,
      supplier: h.supplier ? String(h.supplier) : undefined,
      bookingUrl,
    });
  });

  return results.sort((a, b) => a.price.gross - b.price.gross);
}

/** Datos mock deterministas de OLA para desarrollo sin levantar el sidecar. */
export function mockOlaHotelRates(
  params: HotelSearchParams,
  fixedMarkupUsd: number,
  portalUrl = "https://www.ola.com.ar",
): HotelRate[] {
  const nights = Math.max(
    1,
    Math.round(
      (new Date(params.checkOut).getTime() - new Date(params.checkIn).getTime()) /
        86_400_000,
    ) || 5,
  );
  const mockPayload = {
    destinationCode: 1038,
    hotels: [
      {
        id: "ola-mock-1",
        hotelId: "ola-h257566",
        hotelName: `Holiday Inn ${params.destination} Beach - Oceanfront by IHG`,
        address: "4333 Collins Ave",
        zone: `${params.destination} Beach`,
        stars: 3,
        roomName: "Standard Room",
        mealPlan: "Sólo alojamiento",
        currency: "USD",
        net: Math.round(198.23 * nights * 100) / 100,
        suggestedSale: Math.round(198.23 * nights * 1.163 * 100) / 100,
        taxes: {
          ivaAgency: 16.94,
          managementFee: 21.07,
          totalPayableToOla: Math.round((198.23 * nights + 38.01) * 100) / 100,
          rg5617: Math.round(198.23 * nights * 0.2825 * 100) / 100,
          destinationTaxes: 35 * nights,
        },
        refundable: false,
        onRequest: false,
        supplier: "HotelBeds",
      },
      {
        id: "ola-mock-2",
        hotelId: "ola-h401200",
        hotelName: `Riu Plaza ${params.destination}`,
        address: "3101 Collins Ave",
        zone: `${params.destination} Beach`,
        stars: 4,
        roomName: "Deluxe King",
        mealPlan: "Desayuno buffet",
        currency: "USD",
        net: Math.round(265.0 * nights * 100) / 100,
        suggestedSale: Math.round(265.0 * nights * 1.163 * 100) / 100,
        taxes: {
          ivaAgency: 22.1,
          managementFee: 25.4,
          totalPayableToOla: Math.round((265.0 * nights + 47.5) * 100) / 100,
          rg5617: Math.round(265.0 * nights * 0.2825 * 100) / 100,
          destinationTaxes: 40 * nights,
        },
        refundable: true,
        onRequest: false,
        supplier: "Riu",
      },
    ],
  };

  return mapOlaHotelItems(mockPayload, params, fixedMarkupUsd, portalUrl);
}

export const olaHotelProvider: HotelProvider = {
  id: "ola",
  label: "OLA Mayorista",
  bookable: true,

  async searchRates(params: HotelSearchParams, ctx?: HotelSearchContext): Promise<HotelRate[]> {
    throwIfAborted(ctx?.signal);
    const cfg = olaConfig();
    if (cfg.useMock) {
      return mockOlaHotelRates(params, cfg.markupFixedUsd, cfg.portalUrl);
    }

    const raw = await sidecarJson<unknown>(
      "ola-hotels",
      `${cfg.baseUrl}/hotels/search`,
      {
        destination: params.destination,
        countryCode: params.countryCode,
        checkIn: params.checkIn,
        checkOut: params.checkOut,
        guests: params.guests,
        currency: params.currency,
        market: params.market,
      },
      {
        timeoutMs: cfg.timeoutMs,
        signal: ctx?.signal,
      },
    );
    return mapOlaHotelItems(raw, params, cfg.markupFixedUsd, cfg.portalUrl);
  },
};
