/**
 * Registro de proveedores de vuelos. Traduce la config (FLIGHTS_PROVIDERS) a la
 * lista de FlightProvider habilitados, en orden. Ignav siempre está presente.
 */

import { flightsProviders } from "@/lib/config";
import type { FlightProvider } from "../types";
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

/** Devuelve un proveedor por id (o undefined si no existe). */
export function flightProviderById(id: string): FlightProvider | undefined {
  return ALL[id];
}

/** Proveedores habilitados según config, en orden. Ignora ids desconocidos. */
export function enabledFlightProviders(): FlightProvider[] {
  return flightsProviders()
    .map((id) => ALL[id])
    .filter((p): p is FlightProvider => Boolean(p));
}

/** Solo los proveedores reservables habilitados (para cheapest/calendar). */
export function bookableProviders(): FlightProvider[] {
  return enabledFlightProviders().filter((p) => p.bookable);
}
