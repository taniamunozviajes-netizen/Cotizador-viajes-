/**
 * Punto de venta (POS) / región de tarifas, unificado entre proveedores.
 *
 * El precio de un mismo vuelo cambia según la REGIÓN desde la que se cotiza (el
 * "point of sale"). Cada proveedor expresa el POS distinto:
 *  - **Ignav**: `market` (código de país ISO-2, ej. "US"). Define región y moneda.
 *  - **gflights (fli)**: `country` (= usamos el mismo `market`).
 *  - **itamx (ITA Matrix)**: `salesCity` (código IATA de CIUDAD, no de país).
 *
 * Antes, itamx quedaba SIN salesCity por defecto → ITA cotizaba en el POS local
 * (ej. Argentina), típicamente ~US$100 más caro que el POS de EE.UU. que muestran
 * Google Flights / ITA Matrix reales. Este módulo traduce el `market` (país) del
 * selector a una ciudad de venta representativa, para que el MISMO selector de
 * región maneje el POS de TODOS los proveedores de forma consistente.
 */

/** País (ISO-2) → ciudad de venta (código IATA de ciudad/metro) para ITA Matrix. */
const MARKET_TO_SALES_CITY: Record<string, string> = {
  US: "NYC",
  AR: "BUE",
  ES: "MAD",
  GB: "LON",
  BR: "SAO",
  CL: "SCL",
  MX: "MEX",
  CO: "BOG",
  UY: "MVD",
  PE: "LIM",
  FR: "PAR",
  IT: "ROM",
  DE: "BER",
};

/**
 * Ciudad de venta (salesCity) para ITA Matrix a partir del `market` (país ISO-2).
 * Devuelve undefined si no hay mapeo conocido (itamx usa entonces su default).
 */
export function marketToSalesCity(market: string | undefined | null): string | undefined {
  if (!market) return undefined;
  return MARKET_TO_SALES_CITY[market.trim().toUpperCase()];
}

/**
 * Resuelve el salesCity efectivo para itamx: un override manual (env/panel) tiene
 * prioridad; si no hay, se deriva del `market` del selector de región. Así, elegir
 * "Estados Unidos (USD)" en el form hace que ITA Matrix cotice en POS de EE.UU.
 */
export function resolveSalesCity(
  configured: string | undefined | null,
  market: string | undefined | null,
): string | undefined {
  const manual = configured?.trim();
  if (manual) return manual;
  return marketToSalesCity(market);
}
