/**
 * Registro de proveedores de vuelos. Traduce la config (FLIGHTS_PROVIDERS) a la
 * lista de FlightProvider habilitados, en orden. Ignav siempre está presente.
 */

import { flightsProviders, searchApiConfig } from "@/lib/config";
import { withAnnotations } from "../annotate";
import type { FlightProvider, FlightResult, FlightSearchParams } from "../types";
import { ignavProvider } from "./ignav";
import { itamxProvider } from "./itamx";
import { apifyGoogleFlightsProvider } from "./apify";
import { gflightsProvider } from "./gflights";
import { searchApiProvider } from "./searchapi";
import { liteApiFlightsProvider } from "./liteapi";

const ALL: Record<string, FlightProvider> = {
  ignav: ignavProvider,
  liteapi: liteApiFlightsProvider,
  itamx: itamxProvider,
  gflights: gflightsProvider,
  searchapi: searchApiProvider,
  "apify-gflights": apifyGoogleFlightsProvider,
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
    async search(params: FlightSearchParams): Promise<FlightResult[]> {
      try {
        const res = await primary.search(params);
        if (res.length > 0) return res;
      } catch {
        // primario caído → intentar el fallback
      }
      try {
        return await fallback.search(params);
      } catch {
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
    p.id === "gflights" ? withReferenceFallback(p, searchApiProvider) : p,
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

/** Solo los proveedores reservables habilitados (para cheapest/calendar). */
export function bookableProviders(): FlightProvider[] {
  return enabledFlightProviders().filter((p) => p.bookable);
}
