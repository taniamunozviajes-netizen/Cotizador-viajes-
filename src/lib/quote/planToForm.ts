/**
 * Mapa `SearchPlan` → `FlightFormValues` (F3 ampliado, Etapa C).
 *
 * La IA prefila y DISPARA el mismo flujo que hoy hace el humano: en vez de que el
 * vendedor llene el formulario, `planSearch` produce el plan y esto lo convierte en
 * los valores del `SearchForm`, que se pasan a la `searchFlights` EXISTENTE de
 * `page.tsx` (reusa discovery grid → pick de celda → búsqueda real → paquete F2).
 *
 * PURO y testeable (import de tipo solamente sobre el componente; sin React en runtime).
 */

import type { FlightFormValues } from "@/components/SearchForm";
import type { SearchPlan } from "./planSearch";

/** Valores base del formulario (los que el plan no fija quedan en su default sano). */
export const BASE_FORM: FlightFormValues = {
  origin: "",
  destination: "",
  departureDate: "",
  returnDate: "",
  roundTrip: false,
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: "",
  allowSelfTransfer: true,
  mode: "search",
  flexOutDays: 0,
  flexReturnDays: 0,
  calendarDays: 30,
  depFlex: 3,
  nightsFlex: 2,
  calMode: "month",
  windowDays: 30,
  nightsMin: 7,
  nightsMax: 10,
  useGflights: true,
  useItamx: false,
  useApify: false,
  useTravelpayouts: true,
  useKiwi: false,
  market: "US",
};

/**
 * Convierte el plan en valores del formulario. Modo "month" → calendario ITA
 * (ventana × noches); modo "days" → solo ida, una búsqueda por fecha; modo "search"
 * → búsqueda puntual. Multi-aeropuerto se pasa
 * como lista separada por coma (lo que el SearchForm ya entiende).
 */
export function planToFormValues(plan: SearchPlan): FlightFormValues {
  const f = plan.flight;
  const common: FlightFormValues = {
    ...BASE_FORM,
    origin: f.origins.join(", "),
    destination: f.destinations.join(", "),
    departureDate: f.departureDate,
    adults: f.adults,
    children: f.children,
    infantsInSeat: f.infantsInSeat,
    infantsOnLap: f.infantsOnLap,
    cabinClass: f.cabinClass,
    maxStops: f.maxStops,
    market: f.market,
  };

  if (plan.shape === "month") {
    return {
      ...common,
      mode: "calendar",
      roundTrip: true,
      calMode: "month",
      returnDate: "",
      windowDays: f.windowDays ?? BASE_FORM.windowDays,
      nightsMin: f.nightsMin ?? BASE_FORM.nightsMin,
      nightsMax: f.nightsMax ?? BASE_FORM.nightsMax,
    };
  }

  if (plan.shape === "days") {
    // Solo ida, una búsqueda por cada fecha de la ventana.
    return { ...common, mode: "search", roundTrip: false, returnDate: "", departureDates: f.departureDates };
  }

  // Forma "search": búsqueda puntual (con vuelta si el plan la trae).
  return {
    ...common,
    mode: "search",
    roundTrip: !!f.returnDate,
    returnDate: f.returnDate ?? "",
  };
}
