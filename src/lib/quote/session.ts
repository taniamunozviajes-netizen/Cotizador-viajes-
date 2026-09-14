/**
 * QuoteSession — estado de cotización de primera clase (Fase 1, P0.1).
 *
 * Antes, `page.tsx` sostenía vuelo/hotel/markup en `useState` sueltos, sin vínculo
 * entre sí. Este módulo introduce un objeto de cotización central con un reducer
 * PURO: al elegir vuelo u hotel se recomputa el `package` (paquete vuelo+hotel en
 * USD), de modo que la selección quede siempre consistente. Es la base del
 * multi-turno de la IA (F3+): un estado que se puede leer y mutar por acciones.
 *
 * Aditivo: NO reemplaza los refs de flujo async de `page.tsx` (searchSeq, etc.);
 * solo absorbe los slots de selección + el markup comercial.
 *
 * DESDE 2026-09-13 la app usa el modelo v2 (`./v2/`: opciones → ítems). Este módulo
 * queda por dos razones: `QuoteIntent`/`HotelSearchState` los consume la IA, y la
 * forma v1 es la que `v2/migrate.ts` convierte al leer sesiones guardadas antes.
 */

import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import type { PreferenceProfile } from "@/lib/scoring/types";
import { buildPackage, type PackageCandidate } from "./package";

/**
 * Intención de viaje estructurada. La llena la IA (`parseIntent`, F3): ruta,
 * ventana, noches y pax salen del brief; `preferences` son los pesos+restricciones
 * para el ranking (el presupuesto vive en `preferences.constraints.budgetUsdMax`,
 * única fuente de verdad — no se duplica).
 */
export interface QuoteIntent {
  route?: { origins: string[]; destinations: string[] };
  dateWindow?: { start: string; windowDays: number };
  nightsRange?: { min: number; max: number };
  passengers?: {
    adults: number;
    children: number;
    infantsInSeat: number;
    infantsOnLap: number;
  };
  preferences?: PreferenceProfile;
}

/** Fechas + huéspedes con que se buscó el hotel (el HotelRate no las trae). */
export interface HotelSearchState {
  checkIn: string;
  checkOut: string;
  guests: number;
  /** Destino y país de la búsqueda (para re-cotizar la tarifa). Opcionales: v1 no los tenía. */
  destination?: string;
  countryCode?: string;
}

/** El estado de cotización central. */
export interface QuoteSession {
  intent: QuoteIntent;
  selection: {
    flight: FlightResult | null;
    hotel: HotelRate | null;
    package: PackageCandidate | null;
  };
  /** Fechas del hotel (para reconciliar vuelo↔hotel en el paquete). */
  hotelSearch: HotelSearchState | null;
  commercial: { markupPercent: number; currency: "USD" };
}

export type QuoteAction =
  | { type: "SELECT_FLIGHT"; flight: FlightResult | null }
  | { type: "SELECT_HOTEL"; hotel: HotelRate | null }
  | { type: "SET_HOTEL_SEARCH"; search: HotelSearchState | null }
  | { type: "SET_MARKUP"; percent: number }
  | { type: "SET_INTENT"; intent: Partial<QuoteIntent> }
  // Reemplaza el estado entero. Lo usa la hidratación desde localStorage (Fase 0)
  // y la recuperación de una cotización guardada. Recomputa el paquete por las dudas.
  | { type: "HYDRATE"; session: QuoteSession }
  | { type: "RESET" };

/** Estado inicial. `markupPercent` = default de agencia (hoy 25 en page.tsx). */
export function initialQuoteSession(markupPercent = 25): QuoteSession {
  return {
    intent: {},
    selection: { flight: null, hotel: null, package: null },
    hotelSearch: null,
    commercial: { markupPercent, currency: "USD" },
  };
}

/**
 * Recomputa `selection.package` a partir del estado: si hay vuelo Y hotel, arma el
 * paquete (reconciliado por fechas del vuelo); si no, `package: null`. Deriva del
 * estado, no lo pisa: no toca flight/hotel/hotelSearch.
 */
function recomputePackage(s: QuoteSession): QuoteSession {
  const { flight, hotel } = s.selection;
  const pkg =
    flight && hotel
      ? buildPackage(
          flight,
          hotel,
          s.hotelSearch
            ? { checkIn: s.hotelSearch.checkIn, checkOut: s.hotelSearch.checkOut }
            : null,
        )
      : null;
  return { ...s, selection: { ...s.selection, package: pkg } };
}

/** Reducer PURO del estado de cotización. */
export function quoteReducer(s: QuoteSession, a: QuoteAction): QuoteSession {
  switch (a.type) {
    case "SELECT_FLIGHT":
      return recomputePackage({ ...s, selection: { ...s.selection, flight: a.flight } });
    case "SELECT_HOTEL":
      return recomputePackage({ ...s, selection: { ...s.selection, hotel: a.hotel } });
    case "SET_HOTEL_SEARCH":
      return recomputePackage({ ...s, hotelSearch: a.search });
    case "SET_MARKUP":
      // Cambiar el markup NO re-busca ni toca la selección; recomputa el paquete.
      return recomputePackage({
        ...s,
        commercial: { ...s.commercial, markupPercent: a.percent },
      });
    case "SET_INTENT":
      return { ...s, intent: { ...s.intent, ...a.intent } };
    case "HYDRATE":
      // Confía en el estado recibido pero re-deriva el paquete (defensa: por si el
      // snapshot guardado quedó de una versión previa del cálculo).
      return recomputePackage(a.session);
    case "RESET":
      return initialQuoteSession(s.commercial.markupPercent);
    default:
      return s;
  }
}
