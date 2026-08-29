/** Tipos del dominio de hoteles (integración LiteAPI / Nuitée). */

import type { PriceBreakdown } from "./markup";

export interface HotelSearchParams {
  /** Destino: nombre de ciudad. Se resuelve a hotelIds vía /data/hotels. */
  destination: string;
  /** Código de país ISO-2 del destino (ej. "US"). Requerido por LiteAPI. */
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

/** Una tarifa de hotel normalizada, con el desglose de precio (net/gross/markup). */
export interface HotelRate {
  /** Identificador estable (hotelId + rateId). */
  id: string;
  hotelId: string;
  hotelName: string;
  /** Estrellas del hotel, si están disponibles. */
  stars?: number;
  /** Ciudad del hotel. */
  city?: string;
  /** Nombre del tipo de habitación / tarifa. */
  roomName?: string;
  /** Desglose de precio total de la estadía (net, gross, markup). */
  price: PriceBreakdown;
  /** ID de oferta para el paso de prebook (futuro). */
  offerId?: string;
}

/** Interfaz del cliente de hoteles, para poder mockearlo en tests. */
export interface HotelsClient {
  searchRates(params: HotelSearchParams): Promise<HotelRate[]>;
}
