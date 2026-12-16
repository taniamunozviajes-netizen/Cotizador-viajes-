/** Tipos del dominio de vuelos (multi-proveedor: Ignav + fuentes de referencia). */

import type { PriceBreakdown } from "@/lib/pricing/markup";
import type { PriceProvenance } from "./provenance";

export type CabinClass = "economy" | "premium_economy" | "business" | "first";

export interface FlightSearchParams {
  /** Código IATA de origen, ej. "EZE". */
  origin: string;
  /** Código IATA de destino, ej. "MIA". */
  destination: string;
  /** Fecha de ida en formato YYYY-MM-DD. */
  departureDate: string;
  /** Fecha de vuelta en formato YYYY-MM-DD (opcional -> one-way). */
  returnDate?: string;
  /** Pasajeros por tipo. */
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap: number;
  /** Clase de cabina. */
  cabinClass: CabinClass;
  /** Máximo de escalas (0, 1, 2) o null = sin límite. */
  maxStops?: number | null;
  /** Precio máximo (en la moneda de cotización) o null. */
  maxPrice?: number | null;
  /** Permitir autoconexión (cambiar de avión/aerolínea por cuenta propia). */
  allowSelfTransfer?: boolean;
  /** Mercado, ej. "AR". */
  market: string;
  /** Moneda de cotización, ej. "USD". */
  currency: string;
  /** ID de correlación de la solicitud para trazabilidad/auditoría. */
  requestId?: string;
}

/** Un segmento de vuelo (un tramo operado por un vuelo concreto). */
export interface FlightSegment {
  /** Código IATA de salida. */
  from: string;
  /** Código IATA de llegada. */
  to: string;
  /** Fecha-hora local de salida (ISO sin zona). */
  departsAt: string;
  /** Fecha-hora local de llegada (ISO sin zona). */
  arrivesAt: string;
  /** Código de aerolínea comercializadora, ej. "AA". */
  carrier: string;
  /** Nombre de la aerolínea operadora (puede diferir de la comercializadora). */
  operatingCarrier?: string;
  /** Número de vuelo, ej. "915". */
  flightNumber?: string;
  /** Aeronave, ej. "Boeing 787". */
  aircraft?: string;
  /** Duración del segmento en minutos. */
  durationMinutes?: number;
}

/** Un tramo del viaje (ida o vuelta): uno o varios segmentos encadenados. */
export interface FlightLeg {
  /** Aerolínea principal del tramo. */
  carrier: string;
  /** Duración total del tramo en minutos (puerta a puerta). */
  durationMinutes: number | null;
  /** Cantidad de escalas (segmentos - 1). */
  stops: number;
  segments: FlightSegment[];
}

/** Equipaje incluido. */
export interface BaggageAllowance {
  carryOn?: number | null;
  checked?: number | null;
}

/** Resultado normalizado de una búsqueda de vuelos. */
export interface FlightResult {
  /** Identificador estable del itinerario (para React keys, etc.). */
  id: string;
  /** ID del proveedor de origen: "ignav" | "itamx" | "apify-gflights". */
  provider: string;
  /**
   * true si el itinerario es RESERVABLE (emisión real, ej. Ignav). false para
   * fuentes de PRECIO DE REFERENCIA (itamx/Apify = Google Flights): se muestran
   * para comparar mercado pero NO entran a la cotización vendible.
   */
  bookable: boolean;
  /** ID interno de Ignav, necesario para pedir el link de reserva on-demand. */
  ignavId: string;
  /**
   * Referencia genérica del proveedor para acciones posteriores (booking-token
   * de Google Flights, solution key de itamx, etc.). Ignav usa `ignavId`.
   */
  providerRef?: string;
  /**
   * Precio a mostrar: para fuentes reservables es el PRECIO DE VENTA (gross, con
   * markup); para fuentes de referencia es el precio de mercado tal cual.
   */
  price: number;
  /** Desglose neto/venta/markup (si aplica). Ver priceBreakdown.markup = ganancia. */
  priceBreakdown?: PriceBreakdown;
  currency: string;
  /** Clase de cabina del itinerario. */
  cabinClass?: string;
  /** Tramo de ida. */
  outbound: FlightLeg;
  /** Tramo de vuelta (null si one-way). */
  inbound: FlightLeg | null;
  /** Equipaje incluido, si el proveedor lo informa. */
  bags?: BaggageAllowance;
  /** Condiciones tarifarias (cambios/devolución/equipaje) que `annotateResult` vuelca en `provenance.conditions`. */
  conditions?: PriceProvenance["conditions"];
  /** Requiere autoconexión (el pasajero gestiona la conexión por su cuenta). */
  requiresSelfTransfer?: boolean;
  /**
   * Link directo para reservar. Ignav NO lo devuelve en la búsqueda: se pide
   * aparte con el ignavId (ver getBookingLinks). Vacío hasta ese momento.
   */
  bookingUrl: string;

  // --- Procedencia + normalización a USD (Fase F1) --------------------------
  /**
   * Objeto de procedencia rica: origen, mercado, POS, USD normalizado,
   * verificación y advertencias.
   */
  provenance?: PriceProvenance;

  // Campos planos como espejo por compatibilidad retroactiva durante F1-F2.
  /** @deprecated Usar `provenance.fetchedAt` */
  fetchedAt?: string;
  /** @deprecated Usar `provenance.confidence` */
  confidence?: "estimated" | "confirmed";
  /** @deprecated Usar `provenance.kind` */
  kind?: "sellable" | "reference";
  /** @deprecated Usar `provenance.usd.amount` */
  priceUsd?: number | null;
  /** @deprecated Usar `provenance.usd.rate` */
  fxRate?: number | null;
  /** @deprecated Usar `provenance.usd.asOf` */
  fxAsOf?: string | null;
  /** @deprecated Usar `provenance.usd.stale` */
  fxStale?: boolean;
  /** @deprecated Usar `provenance.usd.normalizedFrom` */
  currencyNormalizedFrom?: string;
}

/** Una opción de reserva devuelta por Ignav para un itinerario. */
export interface BookingOption {
  providerName: string;
  providerType: string;
  fareName?: string;
  price?: number;
  currency?: string;
  url: string;
}

/** Interfaz del cliente de vuelos, para poder mockearlo en tests. */
/**
 * Contexto opcional de una búsqueda: cancelación y correlación de logs. No forma
 * parte de la clave de cache.
 */
export interface SearchContext {
  /** Se aborta cuando el cliente cancela o se desconecta. */
  signal?: AbortSignal;
  /** Id de la request HTTP que originó la búsqueda. */
  requestId?: string;
}

export interface FlightsClient {
  search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]>;
  /** Devuelve las opciones de reserva (links) para un itinerario, por ignavId. */
  getBookingLinks(ignavId: string): Promise<BookingOption[]>;
}

/**
 * Capacidades de descubrimiento de fechas de un proveedor (contrato explícito,
 * Fase 3). Declara qué sabe hacer cada fuente para que las rutas de calendario /
 * descubrimiento elijan la fuente por CAPACIDAD (no por `if id === ...`), y para
 * que el panel las muestre. No dispara nada: solo describe.
 */
export interface FlightCapabilities {
  /** Puede alimentar el calendario de precios 1-D (solo ida). */
  priceCalendar: boolean;
  /**
   * Tiene MATRIZ ida×vuelta NATIVA (una o pocas llamadas), reproyectable a la
   * grilla salida×duración. Ej. LiteAPI `searchFlightsMatrix`, gflights.
   */
  nativeMatrix: boolean;
  /**
   * Sirve como buscador RESERVABLE para el fan-out (búsqueda por fecha con precio
   * vendible). Ej. Ignav, LiteAPI. Las fuentes de referencia van en false.
   */
  reservableSearch: boolean;
  /** Resuelve links / reserva de un itinerario. */
  bookingLinks: boolean;
  /** Capacidad de verificar/re-cotizar una oferta puntual de forma acotada. */
  verifyPrice?: boolean;
  /** Granularidad de punto de venta: país (ISO-2), ciudad (IATA), o sin soporte de POS */
  posGranularity?: "country" | "city" | "none";
  /** Si separa mercado de moneda (ignav=false, itamx/gflights/resto=true) */
  separatesCurrencyFromMarket?: boolean;
  /** Mercados soportados explícitamente (undefined = sin restricción declarada) */
  supportedMarkets?: string[];
  /** Estructuras de viaje que produce */
  structures?: Array<"round-trip" | "one-way" | "multi-city" | "hidden-city">;
  /** Orden de preferencia de la fuente para selección de orquestación */
  preferenceOrder?: number;
  /** Costo estimado por llamada en USD */
  costPerCallUsd?: number;
  /**
   * Capacidades SOPORTADAS por la API pero NO habilitadas hoy (add-on/cuenta/no
   * implementadas). Los booleans de arriba son la capacidad EFECTIVA (lo que
   * realmente funciona) — la orquestación se guía por ellos. Esto es solo
   * informativo para el panel (transparencia: "podría, pero hoy no"). Fase F0 (P8).
   */
  supportedNotEnabled?: Partial<
    Record<"priceCalendar" | "nativeMatrix" | "reservableSearch" | "bookingLinks", true>
  >;
}

/**
 * Un proveedor de vuelos concreto (Ignav, itamx, Apify, ...). Superset de
 * FlightsClient: agrega metadatos (id, label, bookable, capabilities) y hace
 * opcional getBookingLinks (las fuentes de referencia no lo tienen). Como expone
 * `search`, cualquier FlightProvider satisface también FlightSearcher.
 */
export interface FlightProvider {
  /** Id estable: "ignav" | "itamx" | "apify-gflights". */
  id: string;
  /** Nombre para mostrar en la UI, ej. "ITA Matrix". */
  label: string;
  /** true si emite boletos (Ignav); false si es solo precio de referencia. */
  bookable: boolean;
  /** Qué sabe hacer para el descubrimiento de fechas (contrato de capacidades). */
  capabilities: FlightCapabilities;
  search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]>;
  /**
   * Opcional: resuelve las opciones de reserva de un itinerario.
   * - Ignav (reservable): usa solo `ref` (ignavId).
   * - gflights (referencia): necesita además `ctx` (los params de la búsqueda)
   *   para re-ejecutarla y matchear el itinerario por token. Devuelve links de
   *   OTA/aerolínea reales en round-trip; [] en one-way (Google no los da).
   */
  getBookingLinks?(ref: string, ctx?: FlightSearchParams): Promise<BookingOption[]>;
}
