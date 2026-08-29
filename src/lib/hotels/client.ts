/**
 * hotels_client — integración con LiteAPI / Nuitée (https://liteapi.travel).
 *
 * - Corre SOLO en el server (usa la private key).
 * - Soporta modo mock (LITEAPI_USE_MOCK=true) para dev sin llamar a LiteAPI.
 * - Aplica NUESTRO markup sobre la tarifa neta y devuelve net/gross/markup por
 *   separado, para que el vendedor vea su ganancia.
 *
 * Flujo real (verificado contra la API v3.0):
 *   1) GET  /data/hotels?countryCode&cityName&limit  -> hotelIds + nombres
 *   2) POST /hotels/rates  { hotelIds, checkin, checkout, occupancies, ... }
 *      -> data[].roomTypes[].rates[].retailRate.total[].amount  (= neto)
 * El nombre del hotel NO viene en /hotels/rates, por eso se resuelve en el paso 1.
 * Auth: header X-API-Key.
 *
 * prebook/book (reserva real) quedan como pasos futuros.
 */

import { agencyConfig, liteApiConfig } from "@/lib/config";
import { cached } from "@/lib/cache";
import { ApiError } from "@/lib/errors";
import { applyMarkup, resolveMarkupPercent } from "./markup";
import { mockHotelRates } from "./mock";
import type { HotelRate, HotelSearchParams, HotelsClient } from "./types";

/** Timeout defensivo por request a LiteAPI (un endpoint colgado no bloquea). */
const HOTEL_FETCH_TIMEOUT_MS = 15_000;

/**
 * fetch con AbortController (timeout). Igual patrón que las fuentes de vuelos:
 * evita que una llamada colgada a LiteAPI quede esperando indefinidamente.
 */
async function fetchWithTimeout(input: string | URL, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOTEL_FETCH_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Clave de cache estable para una búsqueda de hoteles (sin el markup, que se aplica aparte). */
function hotelCacheKey(params: HotelSearchParams): string {
  return [
    params.destination,
    params.countryCode,
    params.checkIn,
    params.checkOut,
    params.guests,
    params.currency,
    params.market,
  ].join("|");
}

function authHeaders(privateKey: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    accept: "application/json",
    "X-API-Key": privateKey,
  };
}

interface HotelMeta {
  name: string;
  stars?: number;
  city?: string;
}

/** Paso 1: resuelve ciudad -> lista de hotelIds con su metadata. */
async function fetchHotelsByCity(
  cfg: ReturnType<typeof liteApiConfig>,
  params: HotelSearchParams,
  limit: number,
): Promise<Map<string, HotelMeta>> {
  const url = new URL(`${cfg.baseUrl}/data/hotels`);
  url.searchParams.set("countryCode", params.countryCode);
  url.searchParams.set("cityName", params.destination);
  url.searchParams.set("limit", String(limit));

  let res: Response;
  try {
    res = await fetchWithTimeout(url, { headers: authHeaders(cfg.privateKey), cache: "no-store" });
  } catch {
    throw new ApiError("network_error", "No se pudo conectar con LiteAPI.");
  }
  if (!res.ok) {
    throw new ApiError(
      res.status === 401 ? "unauthorized" : "unknown",
      `LiteAPI /data/hotels respondió ${res.status}`,
      res.status,
    );
  }

  const body = (await res.json()) as Record<string, unknown>;
  const hotels = (body.data ?? body.hotels ?? []) as Array<Record<string, unknown>>;
  const map = new Map<string, HotelMeta>();
  for (const h of Array.isArray(hotels) ? hotels : []) {
    const id = String(h.id ?? h.hotelId ?? "");
    if (!id) continue;
    map.set(id, {
      name: String(h.name ?? h.hotelName ?? id),
      stars: h.stars !== undefined ? Number(h.stars) : undefined,
      city: h.city ? String(h.city) : params.destination,
    });
  }
  return map;
}

/**
 * Paso 2 + normalización: toma la respuesta de /hotels/rates y arma HotelRate[]
 * usando el neto real (retailRate.total) y aplicando NUESTRO markup.
 * Toma la tarifa más barata de cada hotel. `meta` aporta el nombre del hotel.
 */
export function parseLiteApiRates(
  raw: unknown,
  meta: Map<string, HotelMeta>,
  params: HotelSearchParams,
  markupPercent: number,
): HotelRate[] {
  const root = raw as Record<string, unknown>;
  if (root?.error) {
    // LiteAPI puede responder HTTP 200 con { error: { code, message } }.
    const err = root.error as Record<string, unknown>;
    const code = Number(err.code);
    throw new ApiError(
      code === 2001 ? "no_availability" : "unknown",
      String(err.message ?? "Error de LiteAPI"),
    );
  }

  const hotels = (root?.data ?? []) as Array<Record<string, unknown>>;
  if (!Array.isArray(hotels)) return [];

  const rates: HotelRate[] = [];

  for (const hotel of hotels) {
    const hotelId = String(hotel.hotelId ?? hotel.id ?? "");
    const roomTypes = (hotel.roomTypes ?? []) as Array<Record<string, unknown>>;

    // Neto más barato entre todas las tarifas de todas las habitaciones.
    let best: { net: number; roomName?: string; offerId?: string } | null = null;
    for (const room of Array.isArray(roomTypes) ? roomTypes : []) {
      const roomRates = (room.rates ?? []) as Array<Record<string, unknown>>;
      for (const rate of Array.isArray(roomRates) ? roomRates : []) {
        const retail = rate.retailRate as Record<string, unknown> | undefined;
        const totalArr = (retail?.total ?? []) as Array<Record<string, unknown>>;
        const net = Number(totalArr?.[0]?.amount ?? 0);
        if (net <= 0) continue;
        if (!best || net < best.net) {
          best = {
            net,
            roomName: rate.name ? String(rate.name) : undefined,
            offerId: room.offerId ? String(room.offerId) : undefined,
          };
        }
      }
    }
    if (!best) continue;

    const m = meta.get(hotelId);
    rates.push({
      id: `${hotelId}`,
      hotelId,
      hotelName: m?.name ?? hotelId,
      stars: m?.stars,
      city: m?.city ?? params.destination,
      roomName: best.roomName,
      price: applyMarkup(best.net, markupPercent, params.currency),
      offerId: best.offerId,
    });
  }

  return rates.sort((a, b) => a.price.gross - b.price.gross);
}

export const liteApiClient: HotelsClient = {
  async searchRates(params: HotelSearchParams): Promise<HotelRate[]> {
    const cfg = liteApiConfig();
    const markupPercent = resolveMarkupPercent(params.markupPercent);

    if (cfg.useMock) {
      return mockHotelRates(params)
        .map((h) => ({
          id: h.hotelId,
          hotelId: h.hotelId,
          hotelName: h.hotelName,
          stars: h.stars,
          city: h.city,
          roomName: h.roomName,
          price: applyMarkup(h.netPerNight, markupPercent, params.currency),
          offerId: h.offerId,
        }))
        .sort((a, b) => a.price.gross - b.price.gross);
    }

    if (!cfg.privateKey) {
      throw new ApiError("invalid_api_key", "Falta configurar LITEAPI_PRIVATE_KEY en el server.");
    }

    // Cache por búsqueda (misma ventana que vuelos): evita repetir el par de
    // llamadas a LiteAPI si el vendedor re-busca el mismo destino/fechas. El
    // markup se aplica DENTRO (el TTL es corto, así que el % vigente es estable).
    return cached(`hotels|${hotelCacheKey(params)}|mk${markupPercent}`, agencyConfig().cacheTtlMs, async () => {
      // Paso 1: resolver hotelIds del destino.
      const meta = await fetchHotelsByCity(cfg, params, 25);
      if (meta.size === 0) {
        throw new ApiError("no_availability", "No se encontraron hoteles en ese destino.");
      }

      // Paso 2: tarifas para esos hoteles.
      const body = {
        hotelIds: Array.from(meta.keys()),
        checkin: params.checkIn,
        checkout: params.checkOut,
        currency: params.currency,
        guestNationality: params.market,
        occupancies: [{ adults: params.guests }],
      };

      let res: Response;
      try {
        res = await fetchWithTimeout(`${cfg.baseUrl}/hotels/rates`, {
          method: "POST",
          headers: authHeaders(cfg.privateKey),
          body: JSON.stringify(body),
          cache: "no-store",
        });
      } catch {
        throw new ApiError("network_error", "No se pudo conectar con LiteAPI.");
      }
      if (!res.ok) {
        throw new ApiError(
          res.status === 401 ? "unauthorized" : "unknown",
          `LiteAPI /hotels/rates respondió ${res.status}`,
          res.status,
        );
      }

      return parseLiteApiRates(await res.json(), meta, params, markupPercent);
    });
  },
};
