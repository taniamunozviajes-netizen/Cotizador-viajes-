/**
 * Registro de proveedores de hoteles (`HOTELS_PROVIDERS`).
 * Default: `["liteapi"]` (100 % compatible con el flujo previo).
 * Al habilitar `"ola"`, el agregador corre ambos en paralelo y unifica duplicados.
 */

import { hotelsProviders } from "@/lib/config";
import type { HotelProvider } from "../types";
import { liteApiHotelProvider } from "./liteapi";
import { olaHotelProvider } from "./ola";

const ALL: Record<string, HotelProvider> = {
  liteapi: liteApiHotelProvider,
  ola: olaHotelProvider,
};

export function hotelProviderById(id: string): HotelProvider | undefined {
  return ALL[id.trim().toLowerCase()];
}

export function enabledHotelProviders(): HotelProvider[] {
  const list = hotelsProviders()
    .map((id) => ALL[id])
    .filter((p): p is HotelProvider => Boolean(p));
  return list.length > 0 ? list : [liteApiHotelProvider];
}
