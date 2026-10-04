/**
 * Proveedor Skiplagged — PRECIO DE REFERENCIA. NO reservable.
 *
 * Sobre el nombre, porque importa: Skiplagged es conocido por el "skiplagging"
 * (ciudad oculta), pero lo que su API devuelve en lo observable son TARIFAS
 * NORMALES — itinerarios que terminan en el destino pedido. Eso es lo que usamos
 * y lo único que entra: una opinión de precio más, gratis.
 *
 * Hidden-city quedó DESCARTADO por decisión de negocio, no por limitación
 * técnica: solo sirve one-way sin equipaje despachado, anula el tramo de vuelta,
 * y las aerolíneas lo prohíben en sus condiciones de transporte. Una agencia con
 * acuerdos comerciales se expone a perderlos. El mismo ahorro lo dan multi-market
 * (F5) y la combinación de one-ways (F6) sin ese riesgo.
 *
 * Endpoint (REST, GET, sin auth):
 *   GET https://skiplagged.com/api/search.php
 *       ?from&to&depart&return?&format=v3&counts[adults]
 *
 * Respuesta (verificada en vivo, 238 itinerarios para EZE→MAD):
 *   { airlines: {CODE: {name}}, flights: {key: {segments[], duration, count}},
 *     itineraries: { outbound: [{flight, one_way_price, data}] } }
 *
 * Dos trampas de esta API:
 *   1. Los precios vienen en CENTAVOS (45900 = USD 459). Olvidarlo mete un precio
 *      100× más caro en una cotización.
 *   2. Las duraciones vienen en SEGUNDOS, no minutos.
 *
 * Sobre el anti-bot (spike S3, verificado en vivo): responde 200 con User-Agent
 * de navegador, pero Cloudflare intercala challenges de forma INTERMITENTE —
 * varias llamadas seguidas andan y de golpe una devuelve HTML. Por eso es una
 * fuente de referencia y no una de la que dependa una cotización: cuando se cae,
 * se cae sola y el resto sigue.
 */

import { skiplaggedConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import { throwIfAborted } from "../searchContext";
import type { SearchContext } from "../types";
import { applyFlightPricing } from "../pricing";
import { httpJson } from "./kit/httpJson";
import type {
  FlightLeg,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  FlightSegment,
} from "../types";

/** User-Agent de navegador: la API responde 403 a clientes sin identificar. */
export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Centavos → unidades. La API cotiza en centavos y confundirlo cuesta 100×. */
export function centsToUnits(cents: unknown): number {
  const n = Number(cents);
  return Number.isFinite(n) ? Math.round(n) / 100 : 0;
}

/** Segundos → minutos (redondeado). La API mide en segundos. */
export function secondsToMinutes(seconds: unknown): number | undefined {
  const n = Number(seconds);
  return Number.isFinite(n) ? Math.round(n / 60) : undefined;
}

/** Forma cruda de un segmento de Skiplagged. */
interface RawSegment {
  airline?: string;
  flight_number?: number | string;
  departure?: { airport?: string; time?: string };
  arrival?: { airport?: string; time?: string };
  duration?: number;
}

/**
 * Normaliza un segmento. Los horarios vienen ISO CON offset
 * ("2026-11-10T14:20:00-03:00"); se conserva tal cual — el offset es información
 * real del vuelo, recortarlo perdería la zona.
 */
export function toSegment(s: RawSegment, airlineNames: Record<string, string> = {}): FlightSegment {
  const carrier = String(s.airline ?? "").trim().toUpperCase();
  return {
    from: String(s.departure?.airport ?? ""),
    to: String(s.arrival?.airport ?? ""),
    departsAt: String(s.departure?.time ?? ""),
    arrivesAt: String(s.arrival?.time ?? ""),
    carrier,
    operatingCarrier: airlineNames[carrier],
    flightNumber: s.flight_number != null ? String(s.flight_number) : undefined,
    durationMinutes: secondsToMinutes(s.duration),
  };
}

/**
 * ¿El itinerario TERMINA en el destino pedido? Si el destino aparece como escala
 * y el vuelo sigue a otro lado, es una ciudad oculta: no entra.
 */
export function endsAtDestination(leg: FlightLeg, destination: string): boolean {
  const last = leg.segments[leg.segments.length - 1]?.to ?? "";
  return last.toUpperCase() === destination.trim().toUpperCase();
}

/** Arma el tramo desde los segmentos de un "flight" de Skiplagged. */
function toLeg(
  raw: { segments?: RawSegment[]; duration?: number; count?: number } | undefined,
  airlineNames: Record<string, string>,
): FlightLeg | null {
  const rawSegs = raw?.segments;
  if (!Array.isArray(rawSegs) || rawSegs.length === 0) return null;
  const segments = rawSegs.map((s) => toSegment(s, airlineNames));
  return {
    carrier: airlineNames[segments[0].carrier] ?? segments[0].carrier ?? "—",
    durationMinutes: secondsToMinutes(raw?.duration) ?? null,
    // `count` es la cantidad de segmentos; las escalas son uno menos.
    stops: Math.max(0, (typeof raw?.count === "number" ? raw.count : segments.length) - 1),
    segments,
  };
}

/**
 * Normaliza la respuesta de Skiplagged a FlightResult[] (provider="skiplagged",
 * bookable=false). Ordena por precio ascendente.
 *
 * Un itinerario referencia su `flight` por clave en el diccionario `flights`: si
 * la clave no existe, se descarta en vez de inventar un itinerario a medias.
 */
export function mapSkiplaggedItems(raw: unknown, params: FlightSearchParams): FlightResult[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  const flights = (root.flights ?? {}) as Record<string, { segments?: RawSegment[]; duration?: number; count?: number }>;
  const itineraries = (root.itineraries ?? {}) as Record<string, unknown>;
  const outbound = itineraries.outbound;
  if (!Array.isArray(outbound)) return [];

  // { "AR": { name: "Aerolíneas Argentinas" } } → { AR: "Aerolíneas Argentinas" }
  const airlineNames: Record<string, string> = {};
  const airlines = (root.airlines ?? {}) as Record<string, { name?: string }>;
  for (const [code, v] of Object.entries(airlines)) {
    if (v?.name) airlineNames[code] = v.name;
  }

  const results: FlightResult[] = [];
  for (const [idx, item] of (outbound as Array<Record<string, unknown>>).entries()) {
    const price = centsToUnits(item.one_way_price);
    if (!(price > 0)) continue;

    const flightKey = typeof item.flight === "string" ? item.flight : "";
    const leg = toLeg(flights[flightKey], airlineNames);
    if (!leg) continue;

    // Descarte de HIDDEN-CITY. Verificado en vivo: entre 238 itinerarios de
    // EZE→MAD vino uno EZE→GRU→MAD→ORY, donde Madrid es ESCALA y no destino. Ese
    // es el producto que Skiplagged es famoso por vender y que acá no se vende:
    // solo sirve sin equipaje despachado, anula el tramo de vuelta, y las
    // aerolíneas lo prohíben — una agencia con acuerdos se expone a perderlos.
    //
    // El filtro va en el mapper a propósito: si estuviera más arriba, un cambio
    // de orquestación podría dejarlo pasar sin que nadie lo note.
    if (!endsAtDestination(leg, params.destination)) continue;

    // `data` es un token firmado del propio Skiplagged; sirve de referencia estable.
    const ref = typeof item.data === "string" ? item.data : undefined;
    results.push({
      id: `skiplagged-${flightKey || `${leg.carrier}-${params.departureDate}-${idx}`}`,
      provider: "skiplagged",
      bookable: false,
      ignavId: "",
      providerRef: ref,
      price,
      currency: "USD", // la API cotiza en USD
      cabinClass: params.cabinClass,
      outbound: leg,
      // Referencia: el tramo de vuelta requeriría una segunda llamada.
      inbound: null,
      bookingUrl: `https://skiplagged.com/flights/${params.origin}/${params.destination}/${params.departureDate}`,
    });
  }

  return results.sort((a, b) => a.price - b.price);
}

/** Arma la URL de búsqueda. `counts[adults]` va con corchetes literales. */
export function buildSkiplaggedUrl(params: FlightSearchParams, baseUrl: string): string {
  const q = new URLSearchParams({
    from: params.origin,
    to: params.destination,
    depart: params.departureDate,
    format: "v3",
    "counts[adults]": String(Math.max(1, params.adults)),
  });
  if (params.returnDate) q.set("return", params.returnDate);
  if (params.children > 0) q.set("counts[children]", String(params.children));
  return `${baseUrl}/search.php?${q.toString()}`;
}

/** Mock determinista (dev sin red). */
function mockSkiplagged(params: FlightSearchParams): FlightResult[] {
  const base = 480 + ((params.origin.charCodeAt(0) + params.destination.charCodeAt(0)) % 150);
  return [
    {
      id: `skiplagged-mock-${params.departureDate}`,
      provider: "skiplagged",
      bookable: false,
      ignavId: "",
      price: base,
      currency: "USD",
      cabinClass: params.cabinClass,
      outbound: {
        carrier: "Aerolíneas Argentinas",
        durationMinutes: 780,
        stops: 0,
        segments: [
          {
            from: params.origin,
            to: params.destination,
            departsAt: `${params.departureDate}T10:00:00-03:00`,
            arrivesAt: `${params.departureDate}T23:00:00-03:00`,
            carrier: "AR",
          },
        ],
      },
      inbound: null,
      bookingUrl: `https://skiplagged.com/flights/${params.origin}/${params.destination}/${params.departureDate}`,
    },
  ];
}

/**
 * Cloudflare responde 403/503 con una página HTML de desafío ("Just a moment...")
 * cuando no reconoce al cliente. No es un problema de credenciales: es un bloqueo.
 * Medido 2026-10-04: desde el `fetch` de Node se bloquea SIEMPRE (huella TLS);
 * el mismo pedido con curl responde 200.
 */
export function skiplaggedErrorCode(status: number, bodyText: string): string | undefined {
  const html = /^s*<(!doctype|html)/i.test(bodyText) || /just a moment/i.test(bodyText);
  return (status === 403 || status === 503) && html ? "blocked" : undefined;
}

export const skiplaggedProvider: FlightProvider = {
  id: "skiplagged",
  label: "Skiplagged",
  bookable: false,
  // Referencia con calendario propio (flex.php, 1 llamada y gratis). Sin matriz
  // nativa ni links de reserva directos.
  capabilities: {
    priceCalendar: true,
    nativeMatrix: false,
    reservableSearch: false,
    bookingLinks: false,
    posGranularity: "none",
    separatesCurrencyFromMarket: false,
    preferenceOrder: 8,
    structures: ["one-way"],
    costPerCallUsd: 0,
  },

  async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
    throwIfAborted(ctx?.signal);
    const cfg = skiplaggedConfig();
    if (cfg.useMock) return applyFlightPricing(mockSkiplagged(params), false, 0);

    let raw: unknown;
    try {
      raw = await httpJson<unknown>(buildSkiplaggedUrl(params, cfg.baseUrl), {
        method: "GET",
        timeoutMs: cfg.timeoutMs,
        signal: ctx?.signal,
        // Sin este UA la API responde 403: es un endpoint pensado para su web.
        headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
        provider: "skiplagged",
        errorCode: skiplaggedErrorCode,
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      // VERIFICADO EN VIVO: Cloudflare intercala un challenge y devuelve HTML
      // donde se esperaba JSON. `res.json()` explota con un SyntaxError crudo que
      // no dice nada útil. Como esto es una fuente de REFERENCIA —una opinión de
      // precio más, no la tarifa que se vende— se traduce a un ApiError tipado y
      // la orquestación sigue con el resto de proveedores.
      throw new ApiError(
        "skiplagged_blocked",
        "Skiplagged respondió con un desafío anti-bot en vez de datos.",
      );
    }

    return applyFlightPricing(mapSkiplaggedItems(raw, params), false, 0);
  },
};
