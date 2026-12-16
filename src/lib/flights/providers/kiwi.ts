/**
 * Proveedor de vuelos Kiwi.com vía servidor MCP público (`https://mcp.kiwi.com`) —
 * PRECIO DE REFERENCIA. NO reservable.
 *
 * Habla MCP Streamable HTTP (JSON-RPC 2.0 sobre `POST`, respuesta SSE o JSON):
 *   1. `initialize`
 *   2. `notifications/initialized`
 *   3. `tools/call` -> `search-flight`
 *
 * Gratis y sin API key. Devuelve itinerarios completos (ida y vuelta cuando se
 * pide `returnDate`), equipaje incluido y `bookingUrl` directo en Kiwi.com.
 */

import { kiwiConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { applyFlightPricing } from "../pricing";
import { isCallerAbort, throwIfAborted } from "../searchContext";
import type {
  BaggageAllowance,
  CabinClass,
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
  SearchContext,
} from "../types";
import { normalizeCabin } from "./kit/normalize";

export const CABIN_TO_KIWI: Record<CabinClass, "M" | "W" | "C" | "F"> = {
  economy: "M",
  premium_economy: "W",
  business: "C",
  first: "F",
};

/** Convierte fecha ISO `YYYY-MM-DD` al formato `DD/MM/YYYY` que exige `search-flight`. */
export function isoToKiwiDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso.trim();
}

/** Segundos -> minutos redondeados (Kiwi MCP devuelve `durationSeconds`). */
function secondsToMinutes(sec: unknown): number | undefined {
  const n = Number(sec);
  return Number.isFinite(n) && n >= 0 ? Math.round(n / 60) : undefined;
}

/**
 * Kiwi MCP devuelve `flightNumber` con el prefijo de aerolínea pegado (ej. "V73729").
 * En la UI mostramos `${carrier} ${flightNumber}`, así que quitamos el prefijo
 * redundante cuando coincide con `carrier`.
 */
function cleanFlightNumber(raw: unknown, carrier: string): string | undefined {
  if (raw == null) return undefined;
  const s = String(raw).trim();
  if (!s) return undefined;
  if (carrier && s.toUpperCase().startsWith(carrier.toUpperCase())) {
    const rest = s.slice(carrier.length).trim();
    return rest || s;
  }
  return s;
}

/** Arma los argumentos para la tool `search-flight` de Kiwi MCP. */
export function buildKiwiSearchArgs(
  params: FlightSearchParams,
  locale = "es",
): Record<string, unknown> {
  const infants = Math.max(0, Math.min(4, (params.infantsInSeat || 0) + (params.infantsOnLap || 0)));
  const args: Record<string, unknown> = {
    flyFrom: params.origin.trim().toUpperCase(),
    flyTo: params.destination.trim().toUpperCase(),
    departureDate: isoToKiwiDate(params.departureDate),
    adults: Math.max(1, Math.min(9, params.adults || 1)),
    children: Math.max(0, Math.min(8, params.children || 0)),
    infants,
    cabinClass: CABIN_TO_KIWI[params.cabinClass] ?? "M",
    currency: (params.currency || "USD").trim().toUpperCase().slice(0, 3),
    locale: (locale || "es").trim().slice(0, 10),
    allow_self_transfer: params.allowSelfTransfer ?? true,
    sort: "price",
  };
  if (params.returnDate) {
    args.returnDate = isoToKiwiDate(params.returnDate);
  }
  if (params.maxStops != null && Number.isFinite(params.maxStops)) {
    args.max_sector_stopovers = Math.max(0, Math.trunc(params.maxStops));
  }
  if (params.maxPrice != null && Number.isFinite(params.maxPrice) && params.maxPrice > 0) {
    args.price_to = Math.round(params.maxPrice);
  }
  return args;
}

/**
 * Parsea una respuesta HTTP de MCP Streamable HTTP: acepta JSON directo o un
 * stream SSE (`event: message\ndata: {...}`).
 */
export function parseMcpResponseText(
  body: string,
  contentType?: string | null,
): Record<string, unknown> {
  const trimmed = body.trim();
  if (!trimmed) {
    throw new ApiError("bad_response", "Kiwi MCP devolvió una respuesta vacía.", undefined, {
      providerId: "kiwi",
    });
  }

  const isJson =
    (contentType && contentType.toLowerCase().includes("application/json")) ||
    trimmed.startsWith("{");

  if (isJson) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Si el server mandó SSE pese al header o texto corrupto, seguimos abajo.
    }
  }

  // SSE: recolectamos todas las líneas `data:` y nos quedamos con la última
  // respuesta JSON-RPC válida (que suele contener `result` o `error`).
  let lastMsg: Record<string, unknown> | null = null;
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        lastMsg = parsed as Record<string, unknown>;
      }
    } catch {
      // Ignora frames parciales o no-JSON
    }
  }

  if (!lastMsg) {
    throw new ApiError("bad_response", "Kiwi MCP devolvió un payload ilegible.", undefined, {
      providerId: "kiwi",
    });
  }
  return lastMsg;
}

interface RawKiwiSegment {
  from?: string;
  to?: string;
  departureTime?: string;
  arrivalTime?: string;
  durationSeconds?: number;
  carrier?: string;
  carrierName?: string;
  flightNumber?: string | number;
}

interface RawKiwiLeg {
  durationSeconds?: number;
  stops?: number;
  cabinClass?: string;
  segments?: RawKiwiSegment[];
}

function mapLeg(raw: RawKiwiLeg | null | undefined): FlightLeg | null {
  if (!raw || !Array.isArray(raw.segments) || raw.segments.length === 0) return null;
  const segments: FlightSegment[] = raw.segments
    .map((s) => {
      const carrier = String(s.carrier ?? "").trim().toUpperCase();
      return {
        from: String(s.from ?? "").trim().toUpperCase(),
        to: String(s.to ?? "").trim().toUpperCase(),
        departsAt: String(s.departureTime ?? "").trim(),
        arrivesAt: String(s.arrivalTime ?? "").trim(),
        carrier,
        operatingCarrier: s.carrierName ? String(s.carrierName).trim() : undefined,
        flightNumber: cleanFlightNumber(s.flightNumber, carrier),
        durationMinutes: secondsToMinutes(s.durationSeconds),
      };
    })
    .filter((s) => s.from && s.to);

  if (segments.length === 0) return null;
  const first = segments[0];
  const carrierName = raw.segments[0]?.carrierName ? String(raw.segments[0].carrierName).trim() : "";

  return {
    carrier: carrierName || first.carrier || "—",
    durationMinutes: secondsToMinutes(raw.durationSeconds) ?? null,
    stops: typeof raw.stops === "number" ? Math.max(0, raw.stops) : Math.max(0, segments.length - 1),
    segments,
  };
}

function mapBaggage(raw: unknown): BaggageAllowance | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const b = raw as Record<string, unknown>;
  const carryOn = b.cabinBag != null && Number.isFinite(Number(b.cabinBag)) ? Number(b.cabinBag) : null;
  const checked = b.checkedBag != null && Number.isFinite(Number(b.checkedBag)) ? Number(b.checkedBag) : null;
  if (carryOn === null && checked === null) return undefined;
  return { carryOn, checked };
}

/**
 * Extrae el payload estructurado desde un envelope JSON-RPC de `tools/call`.
 * Lanza `ApiError` tipado cuando MCP o Kiwi informan error.
 */
export function extractKiwiPayload(rpc: Record<string, unknown>): Record<string, unknown> {
  if (rpc.error && typeof rpc.error === "object") {
    const err = rpc.error as Record<string, unknown>;
    throw new ApiError(
      "kiwi_error",
      `Error JSON-RPC de Kiwi MCP: ${String(err.message ?? "desconocido")}`,
      undefined,
      { providerId: "kiwi", retryable: true },
    );
  }

  const result = (rpc.result ?? {}) as Record<string, unknown>;
  let payload = result.structuredContent as Record<string, unknown> | undefined;

  if (!payload && Array.isArray(result.content)) {
    const textPart = (result.content as Array<Record<string, unknown>>).find(
      (c) => typeof c?.text === "string",
    );
    if (textPart?.text) {
      try {
        const parsed = JSON.parse(String(textPart.text)) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        // cae al chequeo de abajo
      }
    }
  }

  if (!payload) {
    if (result.isError) {
      throw new ApiError("kiwi_error", "Kiwi MCP devolvió un error en search-flight.", undefined, {
        providerId: "kiwi",
        retryable: true,
      });
    }
    throw new ApiError("bad_response", "Kiwi MCP no devolvió structuredContent ni JSON válido.", undefined, {
      providerId: "kiwi",
    });
  }

  if (payload.error) {
    throw new ApiError("kiwi_error", `Kiwi MCP error: ${String(payload.error)}`, undefined, {
      providerId: "kiwi",
      retryable: true,
    });
  }

  return payload;
}

/** Normaliza la respuesta de Kiwi MCP (`structuredContent`) a `FlightResult[]`. */
export function mapKiwiItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  if (root.error) {
    throw new ApiError("kiwi_error", `Kiwi MCP error: ${String(root.error)}`, undefined, {
      providerId: "kiwi",
      retryable: true,
    });
  }

  const list = root.itineraries;
  if (!Array.isArray(list)) return [];

  const fallbackCurrency = String(root.currency || params.currency || "USD").trim().toUpperCase();
  const seenIds = new Set<string>();
  const results: FlightResult[] = [];

  for (const [idx, item] of (list as Array<Record<string, unknown>>).entries()) {
    const price = Number(item.price ?? 0);
    if (!(price > 0)) continue;

    const outbound = mapLeg(item.outbound as RawKiwiLeg | undefined);
    if (!outbound) continue;
    const inbound = mapLeg(item.inbound as RawKiwiLeg | undefined);

    const rawId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `${outbound.carrier}-${params.departureDate}-${idx}`;
    let id = `kiwi-${rawId}`;
    if (seenIds.has(id)) id = `${id}-${idx}`;
    seenIds.add(id);

    const cabinRaw = (item.outbound as RawKiwiLeg | undefined)?.cabinClass;
    results.push({
      id,
      provider: "kiwi",
      bookable: false,
      ignavId: "",
      providerRef: typeof item.id === "string" ? item.id : undefined,
      price,
      currency: fallbackCurrency,
      cabinClass: cabinRaw ? normalizeCabin(cabinRaw) : params.cabinClass,
      outbound,
      inbound,
      bags: mapBaggage(item.baggage),
      bookingUrl: typeof item.bookingUrl === "string" ? item.bookingUrl : "",
    });
  }

  return results.sort((a, b) => a.price - b.price);
}

/** Mock determinista para desarrollo y suite de contrato (sin red). */
function mockKiwiSearch(params: FlightSearchParams): FlightResult[] {
  const base = 520 + ((params.origin.charCodeAt(0) + params.destination.charCodeAt(0)) % 140);
  return [
    {
      id: `kiwi-mock-${params.origin}-${params.destination}-${params.departureDate}`,
      provider: "kiwi",
      bookable: false,
      ignavId: "",
      providerRef: `mock-${params.departureDate}`,
      price: base,
      currency: (params.currency || "USD").toUpperCase(),
      cabinClass: params.cabinClass,
      outbound: {
        carrier: "LATAM Airlines",
        durationMinutes: 540,
        stops: 0,
        segments: [
          {
            from: params.origin,
            to: params.destination,
            departsAt: `${params.departureDate}T09:15:00`,
            arrivesAt: `${params.departureDate}T18:15:00`,
            carrier: "LA",
            operatingCarrier: "LATAM Airlines",
            flightNumber: "450",
            durationMinutes: 540,
          },
        ],
      },
      inbound: params.returnDate
        ? {
            carrier: "LATAM Airlines",
            durationMinutes: 555,
            stops: 0,
            segments: [
              {
                from: params.destination,
                to: params.origin,
                departsAt: `${params.returnDate}T21:00:00`,
                arrivesAt: `${params.returnDate}T06:15:00`,
                carrier: "LA",
                operatingCarrier: "LATAM Airlines",
                flightNumber: "451",
                durationMinutes: 555,
              },
            ],
          }
        : null,
      bags: { carryOn: 1, checked: 0 },
      bookingUrl: `https://www.kiwi.com/en/search/results/${params.origin}/${params.destination}/${params.departureDate}`,
    },
  ];
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function mcpPost(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const code =
      res.status === 429
        ? "rate_limit"
        : res.status === 401 || res.status === 403
          ? "unauthorized"
          : res.status >= 500
            ? "server_error"
            : "http_error";
    throw new ApiError(code, `HTTP ${res.status} desde Kiwi MCP: ${text.slice(0, 200)}`, res.status, {
      providerId: "kiwi",
      retryable: res.status === 429 || res.status >= 500,
    });
  }
  return res;
}

async function runKiwiMcpOnce(
  mcpUrl: string,
  args: Record<string, unknown>,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  const onAbort = () => controller.abort();
  callerSignal?.addEventListener("abort", onAbort, { once: true });

  try {
    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const initRes = await mcpPost(
      mcpUrl,
      baseHeaders,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "cotizador-viajes", version: "1.0.0" },
        },
      },
      controller.signal,
    );
    await initRes.text().catch(() => "");

    const sessionId = initRes.headers?.get("mcp-session-id");
    const sessionHeaders = sessionId ? { ...baseHeaders, "mcp-session-id": sessionId } : baseHeaders;

    await mcpPost(
      mcpUrl,
      sessionHeaders,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      controller.signal,
    ).then((r) => r.text().catch(() => ""));

    const callRes = await mcpPost(
      mcpUrl,
      sessionHeaders,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "search-flight", arguments: args },
      },
      controller.signal,
    );
    const bodyText = await callRes.text();
    const rpc = parseMcpResponseText(bodyText, callRes.headers?.get("content-type"));
    return extractKiwiPayload(rpc);
  } catch (err) {
    if (callerSignal?.aborted || isCallerAbort(err, callerSignal)) {
      throw new ApiError("aborted", "Cancelado por el llamador", undefined, { providerId: "kiwi" });
    }
    if (timedOut) {
      throw new ApiError("timeout", `Kiwi MCP superó el timeout de ${timeoutMs}ms`, 408, {
        providerId: "kiwi",
        retryable: true,
      });
    }
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      "network_error",
      `Error de red contactando Kiwi MCP: ${(err as Error)?.message || String(err)}`,
      undefined,
      { providerId: "kiwi", retryable: true },
    );
  } finally {
    if (timer) clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onAbort);
  }
}

export const kiwiProvider: FlightProvider = {
  id: "kiwi",
  label: "Kiwi MCP",
  bookable: false,
  capabilities: {
    priceCalendar: false,
    nativeMatrix: false,
    reservableSearch: false,
    bookingLinks: false,
    posGranularity: "none",
    separatesCurrencyFromMarket: true,
    preferenceOrder: 7,
    structures: ["one-way", "round-trip"],
    costPerCallUsd: 0,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = kiwiConfig();
    if (cfg.useMock) {
      return applyFlightPricing(mockKiwiSearch(params), false, 0);
    }

    const args = buildKiwiSearchArgs(params, cfg.locale);
    // Kiwi MCP ocasionalmente devuelve un error transitorio ("Something went wrong.")
    // bajo ráfagas; 1 reintento breve resuelve el blip sin alargar demasiado.
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      throwIfAborted(ctx?.signal);
      try {
        const payload = await runKiwiMcpOnce(cfg.mcpUrl, args, cfg.timeoutMs, ctx?.signal);
        return applyFlightPricing(mapKiwiItems(payload, params), false, 0);
      } catch (err) {
        lastErr = err;
        if (isCallerAbort(err, ctx?.signal)) throw err;
        const retryable = err instanceof ApiError && err.retryable && err.code !== "timeout";
        if (!retryable || attempt === 1) throw err;
        await defaultSleep(450);
      }
    }
    throw lastErr;
  },
};
