/** Tipos del dominio de hoteles (multi-proveedor: LiteAPI / Nuitée + OLA Mayorista). */

import type { PriceBreakdown } from "./markup";

export interface HotelSearchParams {
  /** Destino: nombre de ciudad. Se resuelve a hotelIds (LiteAPI) o Code (OLA). */
  destination: string;
  /** Código de país ISO-2 del destino (ej. "US"). Requerido por LiteAPI y desambiguador en OLA. */
  countryCode: string;
  /** Check-in en formato YYYY-MM-DD. */
  checkIn: string;
  /** Check-out en formato YYYY-MM-DD. */
  checkOut: string;
  /** Cantidad de huéspedes (adultos). */
  guests: number;
  /** Override de markup en % para esta búsqueda (opcional). */
  markupPercent?: number;
  /** Moneda de cotización, ej. "USD". */
  currency: string;
  /** Mercado/país, ej. "AR". */
  market: string;
}

/** Contexto opcional de cancelación/correlación para búsquedas de hoteles. */
export interface HotelSearchContext {
  signal?: AbortSignal;
  requestId?: string;
}

/** Impuestos y cargos discriminados del mayorista (no mezclados con el neto base). */
export interface HotelTaxBreakdown {
  /** IVA facturado a la agencia por el mayorista (ej. OLA). */
  ivaAgency?: number | null;
  /** IVA sugerido sobre la venta al pasajero. */
  ivaPassenger?: number | null;
  /** Gasto administrativo / de gestión del mayorista. */
  managementFee?: number | null;
  /** Total a pagar al mayorista (neto + IVA agencia + gasto gestión). */
  totalPayableToProvider?: number | null;
  /** Percepción RG 5617 (ARCA 30% si se liquida en ARS), informada por separado. */
  rg5617?: number | null;
  /** Impuestos o resort fees a abonar en destino. */
  destinationTaxes?: number | null;
}

/** Oferta alternativa del mismo hotel en otro proveedor (resultado del dedupe). */
export interface HotelAlternativeOffer {
  provider: string;
  net: number;
  gross: number;
  currency: string;
  bookingUrl?: string;
  supplier?: string;
}

/** Una tarifa de hotel normalizada, con el desglose de precio (net/gross/markup). */
export interface HotelRate {
  /** Identificador estable (hotelId + rateId). */
  id: string;
  /** Proveedor de origen ("liteapi" | "ola"). */
  provider?: string;
  hotelId: string;
  hotelName: string;
  /** Dirección postal si el proveedor la informa (útil para dedupe). */
  address?: string;
  /** Zona o barrio dentro de la ciudad (ej. "Miami Beach"). */
  zone?: string;
  /** Estrellas del hotel, si están disponibles. */
  stars?: number;
  /** Ciudad del hotel. */
  city?: string;
  /** Nombre del tipo de habitación / tarifa. */
  roomName?: string;
  /** Régimen de comidas (ej. "Sólo alojamiento", "All Inclusive"). */
  mealPlan?: string;
  /** Desglose de precio total de la estadía (net, gross, markup). */
  price: PriceBreakdown;
  /** Venta sugerida por el mayorista (ej. PVP OLA = neto × 1,163), solo referencia. */
  suggestedSale?: number;
  /** Impuestos y cargos separados (IVA, gasto de gestión, RG 5617, tasas en destino). */
  taxes?: HotelTaxBreakdown;
  /** true si permite cancelación sin cargo; false si es no reembolsable. */
  refundable?: boolean;
  /** true si la disponibilidad requiere confirmación ("bajo petición"). */
  onRequest?: boolean;
  /** Bedbank / cadena subyacente reportada por el mayorista (ej. "HotelBeds"). */
  supplier?: string;
  /** Deep link "Ver en OLA" con la búsqueda prellenada en el portal. */
  bookingUrl?: string;
  /** Otras ofertas encontradas para el mismo hotel tras unificar duplicados. */
  alsoOffered?: HotelAlternativeOffer[];
  /** ID de oferta para el paso de prebook (futuro). */
  offerId?: string;

  // --- Normalización a USD (base del sistema, IA-ready) ----------------------
  // Análogo a `FlightResult.priceUsd`: lo puebla la RUTA /api/hotels (server, donde
  // vive la tabla FX) sobre `price.gross`. Permite armar paquetes vuelo+hotel y
  // comparar en USD desde el cliente sin necesitar la tabla FX (server-only).
  /** Precio de venta (gross) normalizado a USD, o null si no hubo tasa. */
  priceUsd?: number | null;
  /** Tasa usada (USD por unidad de la moneda del hotel), o null. */
  fxRate?: number | null;
  /** Fecha de la tasa FX usada (ISO), o null. */
  fxAsOf?: string | null;
  /** true si la tasa FX usada está vieja (> umbral). */
  fxStale?: boolean;
}

/** Contrato de cada proveedor de hoteles en el registry. */
export interface HotelProvider {
  id: string;
  label: string;
  bookable: boolean;
  searchRates(params: HotelSearchParams, ctx?: HotelSearchContext): Promise<HotelRate[]>;
}

/** Interfaz del cliente de hoteles, para poder mockearlo en tests. */
export interface HotelsClient {
  searchRates(params: HotelSearchParams, ctx?: HotelSearchContext): Promise<HotelRate[]>;
}
