/**
 * Agregación multi-proveedor y unificación de hoteles duplicados (`LiteAPI` + `OLA`).
 *
 * Muchos hoteles de OLA (`Ola Click`) provienen de los mismos bedbanks que LiteAPI
 * (HotelBeds, WebBeds, GoGlobal, etc.). Este módulo:
 *  1. Ejecuta todos los proveedores habilitados en paralelo con `Promise.allSettled`
 *     (si OLA tarda o su sidecar está apagado, LiteAPI responde igual).
 *  2. Permite emitir resultados progresivos (`onPartial`) para streaming SSE.
 *  3. Unifica hoteles duplicados por nombre normalizado (+ compatibilidad de estrellas),
 *     quedándose con la tarifa de venta más barata y listando las alternativas en
 *     `alsoOffered[]` ("también en OLA / LiteAPI a USD X").
 */

import { isCallerAbort } from "@/lib/flights/searchContext";
import { log } from "@/lib/log";
import { convertToUsd, getFxTable } from "@/lib/pricing/fx";
import { enabledHotelProviders } from "./providers/registry";
import type {
  HotelAlternativeOffer,
  HotelProvider,
  HotelRate,
  HotelSearchContext,
  HotelSearchParams,
  HotelsClient,
} from "./types";

const CHAIN_SUFFIX_RE =
  /\bby\s+(ihg|hilton|marriott|wyndham|accor|radisson|hyatt|melia|choice)\b/g;

/** Normaliza el nombre de un hotel para comparación entre mayoristas/bedbanks. */
export function normalizeHotelName(name: string): string {
  return (name || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(CHAIN_SUFFIX_RE, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(the|hotel|resort|and|spa|suites?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function comparableGrossUsd(rate: HotelRate): number {
  if (typeof rate.priceUsd === "number" && Number.isFinite(rate.priceUsd)) {
    return rate.priceUsd;
  }
  if (rate.price.currency.toUpperCase() === "USD") {
    return rate.price.gross;
  }
  const fx = convertToUsd(getFxTable(), rate.price.gross, rate.price.currency);
  return fx.amountUsd ?? rate.price.gross;
}

function starsCompatible(a?: number, b?: number): boolean {
  if (!a || !b) return true;
  return Math.abs(a - b) <= 1;
}

function toAltOffer(rate: HotelRate): HotelAlternativeOffer {
  return {
    provider: rate.provider ?? "liteapi",
    net: rate.price.net,
    gross: rate.price.gross,
    currency: rate.price.currency,
    bookingUrl: rate.bookingUrl,
    supplier: rate.supplier,
  };
}

/**
 * Unifica duplicados conservando la opción más económica como principal y las
 * ofertas de otros proveedores (o bedbanks distintos) en `alsoOffered[]`.
 */
export function dedupeHotelRates(rates: HotelRate[]): HotelRate[] {
  const groups: Array<{ key: string; items: HotelRate[] }> = [];

  for (const rate of rates) {
    const key = normalizeHotelName(rate.hotelName);
    if (!key) {
      groups.push({ key: `__raw_${groups.length}`, items: [rate] });
      continue;
    }

    const match = groups.find(
      (g) =>
        g.key === key &&
        g.items.every((existing) => starsCompatible(existing.stars, rate.stars)),
    );
    if (match) {
      match.items.push(rate);
    } else {
      groups.push({ key, items: [rate] });
    }
  }

  const merged: HotelRate[] = groups.map(({ items }) => {
    if (items.length === 1) return items[0];

    const sorted = [...items].sort(
      (a, b) => comparableGrossUsd(a) - comparableGrossUsd(b),
    );
    const winner = sorted[0];
    const winnerProvider = winner.provider ?? "liteapi";

    // Conservar la mejor oferta alternativa de cada otro proveedor (o distinto supplier)
    const seenAlt = new Set<string>();
    const alternatives: HotelAlternativeOffer[] = [
      ...(winner.alsoOffered ?? []),
    ];

    for (const candidate of sorted.slice(1)) {
      const candProvider = candidate.provider ?? "liteapi";
      const altKey =
        candProvider !== winnerProvider
          ? `prov:${candProvider}`
          : candidate.supplier && candidate.supplier !== winner.supplier
            ? `sup:${candProvider}:${candidate.supplier}`
            : "";
      if (!altKey || seenAlt.has(altKey)) continue;
      seenAlt.add(altKey);
      alternatives.push(toAltOffer(candidate));
    }

    // Completar metadatos faltantes en el ganador si la alternativa los tenía
    return {
      ...winner,
      stars: winner.stars ?? sorted.find((x) => x.stars)?.stars,
      address: winner.address ?? sorted.find((x) => x.address)?.address,
      bookingUrl: winner.bookingUrl ?? sorted.find((x) => x.bookingUrl)?.bookingUrl,
      alsoOffered: alternatives.length > 0 ? alternatives : undefined,
    };
  });

  return merged.sort((a, b) => comparableGrossUsd(a) - comparableGrossUsd(b));
}

export interface SearchHotelsMultiOptions {
  ctx?: HotelSearchContext;
  onPartial?: (event: {
    provider: string;
    providerRates: HotelRate[];
    rates: HotelRate[];
  }) => void;
}

export interface SearchHotelsMultiResult {
  rates: HotelRate[];
  providersSucceeded: string[];
  providersFailed: Array<{ provider: string; error: string }>;
}

/**
 * Ejecuta `providers` en paralelo; tolera fallas parciales y sólo propaga el
 * primer error si TODOS los proveedores fallaron sin devolver tarifas.
 */
export async function searchHotelsMulti(
  params: HotelSearchParams,
  providers: HotelProvider[] = enabledHotelProviders(),
  options: SearchHotelsMultiOptions = {},
): Promise<SearchHotelsMultiResult> {
  if (providers.length === 0) {
    return { rates: [], providersSucceeded: [], providersFailed: [] };
  }

  const accumulated: HotelRate[] = [];
  const providersSucceeded: string[] = [];
  const providersFailed: Array<{ provider: string; error: string }> = [];
  let firstError: unknown = null;

  await Promise.allSettled(
    providers.map(async (provider) => {
      try {
        const list = await provider.searchRates(params, options.ctx);
        const tagged = list.map((r) => ({ ...r, provider: r.provider ?? provider.id }));
        providersSucceeded.push(provider.id);
        accumulated.push(...tagged);
        if (options.onPartial) {
          options.onPartial({
            provider: provider.id,
            providerRates: tagged,
            rates: dedupeHotelRates(accumulated),
          });
        }
      } catch (err) {
        if (isCallerAbort(err, options.ctx?.signal)) {
          throw err;
        }
        if (!firstError) firstError = err;
        const msg = err instanceof Error ? err.message : String(err);
        providersFailed.push({ provider: provider.id, error: msg });
        log.warn("hotels.provider_failed", {
          provider: provider.id,
          error: msg.slice(0, 200),
        });
      }
    }),
  );

  if (options.ctx?.signal?.aborted) {
    throw options.ctx.signal.reason ?? new DOMException("Aborted", "AbortError");
  }

  if (providersSucceeded.length === 0 && firstError) {
    throw firstError;
  }

  return {
    rates: dedupeHotelRates(accumulated),
    providersSucceeded,
    providersFailed,
  };
}

/** Cliente compatible con `HotelsClient` respaldado por todos los proveedores activos. */
export const multiHotelsClient: HotelsClient = {
  async searchRates(params: HotelSearchParams, ctx?: HotelSearchContext): Promise<HotelRate[]> {
    const res = await searchHotelsMulti(params, enabledHotelProviders(), { ctx });
    return res.rates;
  },
};
