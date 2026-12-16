/**
 * Registro de proveedores de vuelos. Traduce la config (FLIGHTS_PROVIDERS) a la
 * lista de FlightProvider habilitados, en orden.
 */

import { flightsProviders, searchApiConfig } from "@/lib/config";
import { withAnnotations } from "../annotate";
import type { DiscoveryPriceRow } from "../discovery";
import type {
  FlightCapabilities,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  SearchContext,
} from "../types";
import { ignavProvider } from "./ignav";
import { itamxProvider } from "./itamx";
import { apifyGoogleFlightsProvider } from "./apify";
import { gflightsProvider } from "./gflights";
import { searchApiProvider } from "./searchapi";
import { liteApiFlightsProvider } from "./liteapi";
import { olaProvider } from "./ola";
import { travelpayoutsProvider } from "./travelpayouts";
import { skiplaggedProvider } from "./skiplagged";
import { kiwiProvider } from "./kiwi";
import { log } from "@/lib/log";
import { isCallerAbort, withCallLog } from "../searchContext";
import { moduleFromProvider, type FlightOps, type ProviderModule } from "./kit/module";
import { itamxCalendar, itamxDurationSweep } from "./itamxCalendar";
import { gflightsCalendar } from "./gflightsCalendar";
import { gflightsDurationSweep } from "./gflightsMatrix";
import { searchApiCalendarMaxCalls, searchApiDurationSweep } from "./searchapiCalendar";
import { travelpayoutsCalendar, travelpayoutsDurationSweep } from "./travelpayouts";

// Cada hoja se envuelve UNA vez con el log por llamada (provider.call).
const ALL: Record<string, FlightProvider> = {
  ignav: withCallLog(ignavProvider),
  liteapi: withCallLog(liteApiFlightsProvider),
  ola: withCallLog(olaProvider),
  itamx: withCallLog(itamxProvider),
  gflights: withCallLog(gflightsProvider),
  searchapi: withCallLog(searchApiProvider),
  "apify-gflights": withCallLog(apifyGoogleFlightsProvider),
  travelpayouts: withCallLog(travelpayoutsProvider),
  skiplagged: withCallLog(skiplaggedProvider),
  kiwi: withCallLog(kiwiProvider),
};

/** Devuelve un proveedor por id (o undefined si no existe), con anotación central. */
export function flightProviderById(id: string): FlightProvider | undefined {
  const p = ALL[id];
  return p ? withAnnotations(p) : undefined;
}

/**
 * Decora un proveedor de REFERENCIA con un fallback: si el primario tira o viene
 * VACÍO (típico del muro anti-bot de Google en `fli`), consulta el `fallback` y
 * devuelve eso. Mantiene id/label/capabilities/getBookingLinks del primario, así
 * los leaves siguen puros y la política del híbrido vive en la orquestación (no
 * escondida dentro del provider). Ver PLAN-PISO-PRE-IA-v2.md (Tanda 2/3).
 */
export function withReferenceFallback(
  primary: FlightProvider,
  fallback: FlightProvider,
): FlightProvider {
  return {
    ...primary,
    async search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]> {
      try {
        const res = await primary.search(params, ctx);
        if (res.length > 0) return res;
      } catch (err) {
        // Cancelado por el llamador: no se consulta el fallback.
        if (isCallerAbort(err, ctx?.signal)) throw err;
        log.warn("provider.fallback", { provider: primary.id, op: "search", status: "primary_failed", error: err });
      }
      try {
        return await fallback.search(params, ctx);
      } catch (err) {
        if (isCallerAbort(err, ctx?.signal)) throw err;
        log.warn("provider.fallback", { provider: fallback.id, op: "search", status: "fallback_failed", error: err });
        return [];
      }
    },
    getBookingLinks: primary.getBookingLinks
      ? (ref: string, ctx?: FlightSearchParams) => primary.getBookingLinks!(ref, ctx)
      : undefined,
  };
}

/** true si SearchApi está usable (key cargada o modo mock). */
function searchApiUsable(): boolean {
  const cfg = searchApiConfig();
  return cfg.useMock || Boolean(cfg.key);
}

/**
 * Aplica la política del híbrido de Google Flights: envuelve `gflights` (API
 * interna `fli`, primaria) con `searchapi` (SIN muro) como fallback, cuando
 * SearchApi está configurada. Idempotente sobre otros proveedores.
 */
function applyGoogleFlightsHybrid(providers: FlightProvider[]): FlightProvider[] {
  if (!searchApiUsable()) return providers;
  return providers.map((p) =>
    p.id === "gflights" ? withReferenceFallback(p, ALL.searchapi) : p,
  );
}

/** Proveedores habilitados según config, en orden. Ignora ids desconocidos. */
export function enabledFlightProviders(): FlightProvider[] {
  const base = flightsProviders()
    .map((id) => ALL[id])
    .filter((p): p is FlightProvider => Boolean(p));
  // Anota (procedencia + USD) DESPUÉS del híbrido, para envolver la búsqueda final.
  return applyGoogleFlightsHybrid(base).map(withAnnotations);
}

/**
 * Proveedores que corre una búsqueda: los PEDIDOS que además estén HABILITADOS.
 * - Sin pedido explícito: todos los habilitados.
 * - Con pedido explícito: solo la intersección, aunque quede vacía. Un id apagado
 *   o desconocido se ignora; no se cae a "todos" (eso re-correría fuentes pagas
 *   que el llamador no pidió).
 */
export function resolveRequestedProviders(
  requested: readonly string[] | undefined,
  enabled: FlightProvider[] = enabledFlightProviders(),
): FlightProvider[] {
  if (!requested || requested.length === 0) return enabled;
  const wanted = new Set(requested.map((s) => s.trim().toLowerCase()).filter(Boolean));
  return enabled.filter((p) => wanted.has(p.id.toLowerCase()));
}

/**
 * Calendario de Google Flights: directo (sidecar `fli`, gratis) y, SOLO si falla o
 * está bloqueado, el respaldo pago de SearchApi (tope de llamadas por grilla). Las
 * filas del respaldo llevan `source: "searchapi"` para que la grilla lo diga. Si el
 * respaldo tampoco responde, se informa la falla ORIGINAL de Google.
 */
export async function gflightsGridWithPaidFallback(
  params: FlightSearchParams,
  axes: { startDate: string; windowDays: number; nights: number[] },
  signal?: AbortSignal,
): Promise<DiscoveryPriceRow[]> {
  try {
    return await gflightsDurationSweep(params, axes.startDate, axes.windowDays, axes.nights);
  } catch (err) {
    if (isCallerAbort(err, signal)) throw err;
    if (!searchApiConfig().key || searchApiCalendarMaxCalls() === 0) throw err;
    try {
      const rows = await searchApiDurationSweep(params, axes.startDate, axes.windowDays, axes.nights, signal);
      if (rows.length > 0) return rows;
    } catch (fallbackErr) {
      log.warn("searchapi.calendar_fallback_failed", {
        error: fallbackErr instanceof Error ? fallbackErr.message.slice(0, 200) : String(fallbackErr),
      });
    }
    throw err;
  }
}

/**
 * Operaciones de fecha que hoy viven en funciones sueltas, por proveedor. Es el
 * único lugar que sabe "quién sabe hacer qué" además de buscar: el motor de fechas
 * las pide por operación (`providersWith(flightModules(), "durationGrid")`).
 */
const EXTRA_OPS: Record<string, Partial<Omit<FlightOps, "search">>> = {
  itamx: {
    durationGrid: (params, axes, ctx) =>
      itamxDurationSweep(params, axes.startDate, axes.windowDays, axes.nights, ctx?.signal),
    priceCalendar: (params, days) => itamxCalendar(params, days),
  },
  gflights: {
    durationGrid: (params, axes, ctx) => gflightsGridWithPaidFallback(params, axes, ctx?.signal),
    priceCalendar: (params, days) => gflightsCalendar(params, days),
  },
  travelpayouts: {
    durationGrid: (params, axes, ctx) =>
      travelpayoutsDurationSweep(params, axes.startDate, axes.windowDays, axes.nights, ctx?.signal),
    priceCalendar: (params, days, ctx) => travelpayoutsCalendar(params, days, ctx?.signal),
  },
};

/** Un proveedor como `ProviderModule`, con sus operaciones de fecha. */
export function toFlightModule(provider: FlightProvider): ProviderModule {
  return moduleFromProvider(provider, EXTRA_OPS[provider.id]);
}

/** Proveedores habilitados como `ProviderModule` (contrato por operaciones). */
export function flightModules(): ProviderModule[] {
  return enabledFlightProviders().map(toFlightModule);
}

/** Solo los proveedores reservables habilitados (para cheapest/calendar). */
export function bookableProviders(): FlightProvider[] {
  return enabledFlightProviders().filter((p) => p.bookable);
}

/**
 * Devuelve todos los proveedores habilitados que soportan una capability dada,
 * ordenados por su preferenceOrder declarado (menor orden = más prioritario).
 */
export function providersWith(capability: keyof FlightCapabilities): FlightProvider[] {
  return enabledFlightProviders()
    .filter((p) => Boolean(p.capabilities[capability]))
    .sort(
      (a, b) =>
        (a.capabilities.preferenceOrder ?? 99) - (b.capabilities.preferenceOrder ?? 99),
    );
}
