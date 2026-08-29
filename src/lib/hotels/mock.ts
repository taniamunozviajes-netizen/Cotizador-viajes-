/**
 * Datos de prueba de hoteles para dev sin llamar a LiteAPI.
 * Se activan con LITEAPI_USE_MOCK=true.
 *
 * Devuelve tarifas NETAS; el markup se aplica después en el client/route,
 * igual que con datos reales.
 */

import type { HotelSearchParams } from "./types";

export interface MockNetRate {
  hotelId: string;
  hotelName: string;
  stars: number;
  city: string;
  roomName: string;
  /** Neto por noche. */
  netPerNight: number;
  offerId: string;
}

const HOTELS = [
  { hotelId: "h1", hotelName: "Hotel Costa Azul", stars: 4, roomName: "Doble Estándar", netPerNight: 82 },
  { hotelId: "h2", hotelName: "Gran Hotel Central", stars: 5, roomName: "Suite Junior", netPerNight: 145 },
  { hotelId: "h3", hotelName: "Posada del Sol", stars: 3, roomName: "Doble Superior", netPerNight: 54 },
  { hotelId: "h4", hotelName: "City Loft Boutique", stars: 4, roomName: "Loft con desayuno", netPerNight: 98 },
];

/** Cantidad de noches entre dos fechas YYYY-MM-DD (mínimo 1). */
export function nightsBetween(checkIn: string, checkOut: string): number {
  const a = Date.parse(`${checkIn}T00:00:00Z`);
  const b = Date.parse(`${checkOut}T00:00:00Z`);
  const nights = Math.round((b - a) / (1000 * 60 * 60 * 24));
  return Math.max(1, nights);
}

export function mockHotelRates(params: HotelSearchParams): MockNetRate[] {
  const nights = nightsBetween(params.checkIn, params.checkOut);
  return HOTELS.map((h) => ({
    hotelId: h.hotelId,
    hotelName: h.hotelName,
    stars: h.stars,
    city: params.destination,
    roomName: h.roomName,
    // Neto total de la estadía para todos los huéspedes.
    netPerNight: h.netPerNight,
    netTotal: h.netPerNight * nights * Math.max(1, Math.ceil(params.guests / 2)),
    offerId: `offer-${h.hotelId}-${params.checkIn}`,
  })).map((h) => ({
    hotelId: h.hotelId,
    hotelName: h.hotelName,
    stars: h.stars,
    city: h.city,
    roomName: h.roomName,
    netPerNight: h.netTotal, // usamos el total de la estadía como "net"
    offerId: h.offerId,
  }));
}
