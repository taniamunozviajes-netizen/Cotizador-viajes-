/**
 * QuoteSession v2 — el modelo de un QUOTE BUILDER, no de un resumen.
 *
 * v1 (`../session.ts`) sostenía 1 vuelo + 1 hotel + un paquete derivado. No podía
 * representar varias propuestas para el cliente, traslados/seguros/extras, markup
 * por ítem ni precio por persona. v2:
 *
 *   sesión → opciones (A/B/C) → ítems tipados
 *
 * Reglas de dinero (todas en USD, base del sistema):
 *   - Cada ítem guarda su NETO (`netUsd`: lo que paga la agencia).
 *   - La venta se DERIVA: neto × (1 + markup/100), con el markup del ítem si lo
 *     tiene (override) o el de la opción. Nunca se guarda un precio de venta.
 *   - El redondeo se aplica al total de la opción, no a cada ítem.
 *
 * `QuoteIntent` y `HotelSearchState` se reusan de v1: los consumen la IA y el
 * research, que no cambian.
 */

import type { FlightResult } from "@/lib/flights/types";
import type { TripStructure } from "@/lib/flights/tripStructure";
import type { HotelRate } from "@/lib/hotels/types";
import type { HotelSearchState, QuoteIntent } from "../session";
import type { CopilotThread, ThreadAction } from "@/lib/copilot/thread";
import type { QuoteSearchState, SearchStateAction } from "@/lib/copilot/state";

export type { HotelSearchState, QuoteIntent };

export type ItemKind = "flight" | "hotel" | "transfer" | "insurance" | "extra";

/**
 * Confiabilidad del precio del ítem:
 *  - confirmed: tarifa vendible real (Ignav / LiteAPI).
 *  - estimated: estimado de un calendario (ITA suele estar arriba de la tarifa real).
 *  - reference: precio de mercado de una fuente no reservable (comparar, no vender).
 *  - stale:     se intentó re-cotizar y el itinerario ya no existe / venció.
 */
export type PriceStatus = "confirmed" | "estimated" | "reference" | "stale";

export interface Pax {
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap: number;
}

export interface QuoteItem {
  id: string;
  kind: ItemKind;
  /** Línea principal legible, p. ej. "EZE → GIG · LATAM". */
  title: string;
  /** Línea secundaria, p. ej. "20 sep – 27 sep · directo · ida y vuelta". */
  meta: string;
  /** Costo neto en USD. */
  netUsd: number;
  /** Override de markup del ítem. `undefined` = usa el de la opción. */
  markupPercent?: number;
  /** Cuántos pasajeros cubre el precio del proveedor (para el precio por persona). */
  pricedPax: number;
  status: PriceStatus;
  /** Proveedor de origen ("ignav", "liteapi", "manual", …). Dato del vendedor. */
  source: string;
  /** Momento en que se obtuvo el precio (ISO). */
  pricedAt: string;
  /**
   * Precio de REFERENCIA de mercado del mismo itinerario (ITA Matrix / Google
   * Flights) al momento de agregarlo. Dato del vendedor: no va al cliente.
   */
  reference?: { usd: number; source: string; at?: string };
  /** YYYY-MM-DD. Vuelo: ida. Hotel: check-in. */
  startDate?: string;
  /** YYYY-MM-DD. Vuelo: vuelta. Hotel: check-out. */
  endDate?: string;
  /** Aviso si el precio no se pudo pasar a USD (el neto quedó en la moneda original). */
  currencyNote?: string;
  /** Snapshot del resultado original (para re-cotizar y para mostrar detalle). */
  ref?: {
    flight?: FlightResult;
    hotel?: HotelRate;
    hotelQuery?: HotelQuery;
    /**
     * F6: la FORMA en que se armó este vuelo (ida y vuelta, dos one-way, otro
     * mercado). Trae sus riesgos y sus condiciones combinadas. Si está y es
     * `one-way-combo`, la UI DEBE mostrar los riesgos: son dos tickets separados.
     */
    tripStructure?: TripStructure;
  };
}

/** Búsqueda de hotel completa (lo que hace falta para volver a cotizar la tarifa). */
export interface HotelQuery {
  destination: string;
  countryCode: string;
  checkIn: string;
  checkOut: string;
  guests: number;
}

/** Pasos de redondeo del total de una opción (0 = sin redondeo). */
export type Rounding = 0 | 1 | 5 | 10;

export interface QuoteOption {
  id: string;
  /** "A", "B", "C"… */
  label: string;
  items: QuoteItem[];
  /** Markup por defecto de la opción (%). */
  markupPercent: number;
  rounding: Rounding;
  /** Texto libre para el cliente (F5). */
  includes?: string;
  excludes?: string;
}

export interface QuoteSessionV2 {
  schemaVersion: 2;
  clientName?: string;
  intent: QuoteIntent;
  pax: Pax;
  currency: "USD";
  options: QuoteOption[];
  activeOptionId: string;
  /** Fechas + huéspedes con que se buscó el hotel (el HotelRate no las trae). */
  hotelSearch: HotelSearchState | null;
  /** Hasta cuándo se sostienen los precios (ISO), si se definió. */
  validUntil?: string;
  /** Oculta neto, margen y fuentes (el vendedor comparte pantalla con el cliente). */
  clientMode: boolean;
  /**
   * Hilo del copiloto de ESTA cotización (F10). Campo opcional y aditivo: las
   * sesiones v2 anteriores simplemente no lo tienen (no hizo falta subir la versión).
   */
  thread?: CopilotThread;
  /**
   * Estado estructurado del copiloto (Fase 2): supuestos, requisitos, búsquedas con su
   * dataset, foco, decisiones y gasto. Opcional y aditivo, como `thread`.
   */
  copilot?: QuoteSearchState;
}

/** Cómo trata ADD_ITEM a los ítems existentes del mismo tipo. */
export type AddMode = "replace-kind" | "append";

export type QuoteActionV2 =
  /**
   * F6: `ackRisks` es el acuse del vendedor de que vio los riesgos de una
   * estructura combinada. Sin él, un ítem con `tripStructure` riesgosa NO entra
   * a la opción — para que dos tickets separados nunca lleguen a un cliente por
   * un clic distraído.
   */
  | { type: "ADD_ITEM"; item: QuoteItem; optionId?: string; mode?: AddMode; ackRisks?: boolean }
  | { type: "REMOVE_ITEM"; itemId: string; optionId?: string }
  | { type: "REMOVE_KIND"; kind: ItemKind; optionId?: string }
  | { type: "RESTORE_ITEM"; item: QuoteItem; optionId: string; index: number }
  | { type: "SET_ITEM_MARKUP"; itemId: string; percent: number | undefined; optionId?: string }
  | {
      type: "UPDATE_ITEM";
      itemId: string;
      patch: Partial<Pick<QuoteItem, "title" | "meta" | "netUsd">>;
      optionId?: string;
    }
  | {
      type: "REPRICE_ITEM";
      itemId: string;
      netUsd: number;
      pricedAt: string;
      status: PriceStatus;
      optionId?: string;
    }
  | { type: "ADD_OPTION" }
  | { type: "REMOVE_OPTION"; optionId: string }
  | { type: "RENAME_OPTION"; optionId: string; label: string }
  | { type: "SET_ACTIVE_OPTION"; optionId: string }
  | { type: "SET_OPTION_MARKUP"; percent: number; optionId?: string }
  | { type: "SET_ROUNDING"; rounding: Rounding; optionId?: string }
  | { type: "SET_OPTION_TEXT"; includes?: string; excludes?: string; optionId?: string }
  | { type: "SET_VALID_UNTIL"; date: string | undefined }
  | { type: "SET_PAX"; pax: Pax }
  | { type: "SET_INTENT"; intent: Partial<QuoteIntent> }
  | { type: "SET_HOTEL_SEARCH"; search: HotelSearchState | null }
  | { type: "SET_CLIENT_MODE"; on: boolean }
  | { type: "SET_CLIENT_NAME"; name: string }
  | { type: "THREAD"; action: ThreadAction }
  | { type: "COPILOT"; action: SearchStateAction }
  | { type: "HYDRATE"; session: QuoteSessionV2 }
  | { type: "RESET" };
