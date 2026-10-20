/**
 * planSearch — intención → parámetros de búsqueda masiva (F3 ampliado).
 *
 * Traduce un `QuoteIntent` (lo que la IA interpretó + el humano confirmó) a un
 * pedido concreto para el motor de búsqueda que YA existe (`/api/flights/discovery`
 * en modo mes, o `/api/flights`). PURO y DETERMINISTA: la FORMA la decide una regla,
 * no la IA — así el costo (Ignav es pago) queda acotado y previsible.
 *
 * Regla de forma:
 *   - `dateWindow` + `nightsRange`  → forma "month": barrido masivo salida × noches
 *     (referencia barata gflights/itamx + verificación top-K vendible en Ignav).
 *   - ventana de >1 día SIN noches  → forma "days": solo ida, UNA búsqueda por cada
 *     fecha de la ventana (antes buscaba solo la de inicio). Junta el dataset completo
 *     del período (todos los itinerarios con sus escalas) para rankear y consultar.
 *   - solo `dateWindow.start`       → forma "search": búsqueda puntual.
 *
 * Códigos de ciudad con varios aeropuertos (BUE, NYC, LON…) se expanden a sus
 * aeropuertos en las formas "days" y "search" (Ignav busca por aeropuerto): TUC→BUE
 * busca AEP y EZE. La grilla "month" queda como estaba (un aeropuerto por grilla).
 *   - sin ruta o sin fecha          → plan NO ejecutable (falta confirmación humana).
 *
 * `estimatedCost` estima las llamadas a Ignav para mostrarlas ANTES de gastar
 * (el confirm de costo de la UI). No busca nada por sí mismo.
 */

import type { CabinClass } from "@/lib/flights/types";
import { DEFAULT_COMBO_CAP } from "@/lib/flights/multiSearch";
import type { QuoteIntent } from "./session";
import { AIRPORT_CITY } from "./researchPool";

/** Defaults de agencia necesarios para completar lo que el intent no fija. */
export interface AgencyDefaults {
  /** Punto de venta (market) por defecto, ej. "US". */
  market: string;
}

/** Parámetros de búsqueda ya resueltos (mapeables a POST body o a FlightFormValues). */
export interface PlannedFlightSearch {
  origins: string[];
  destinations: string[];
  /** Modo month: primer día de la ventana. Modo search: fecha de ida. */
  departureDate: string;
  /**
   * Modo days: TODAS las fechas de salida que se buscan (una búsqueda por fecha y
   * por par de aeropuertos). El dataset resultante es la base de los rankings y de
   * las consultas de la IA sobre el período.
   */
  departureDates?: string[];
  /** Modo search puntual con vuelta deducida (raro; normalmente lo elige la celda). */
  returnDate?: string;
  /** Modo month: días de la ventana de salida hacia adelante. */
  windowDays?: number;
  /** Modo month: mínimo de noches del rango. */
  nightsMin?: number;
  /** Modo month: máximo de noches del rango. */
  nightsMax?: number;
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap: number;
  cabinClass: CabinClass;
  maxStops: number | null;
  market: string;
}

/** Pedido de hotel derivado (para el paquete F2 aguas abajo). Best-effort. */
export interface PlannedHotelSearch {
  /** Destino (IATA de ciudad/aeropuerto); el humano puede refinarlo. */
  destination: string;
  guests: number;
  /** Solo cuando hay fecha + noches concretas; en modo mes lo fija el pick de celda. */
  checkIn?: string;
  checkOut?: string;
}

export interface SearchPlan {
  shape: "month" | "days" | "search";
  /** false si falta ruta o fecha: no se puede disparar sin que el humano complete. */
  executable: boolean;
  /** Qué falta para poder ejecutar (para el confirm/chips de la UI). */
  missing: string[];
  flight: PlannedFlightSearch;
  hotel?: PlannedHotelSearch;
  /** Estimación de llamadas a Ignav (mostrar antes de gastar). */
  estimatedCost: { ignavCalls: number; note: string };
  /** Aviso para la ficha: qué se va a recorrer y qué se asumió (null si nada). */
  notice: string | null;
}

/**
 * Celdas top-K que el discovery en modo mes verifica como vendibles en Ignav.
 * Espeja `MONTH_TOP_K` de [discovery/route.ts]; el barrido de referencia
 * (gflights/itamx) no consume Ignav, solo la verificación de las K más baratas.
 */
const MONTH_TOP_K = 8;

/** Suma `days` a una fecha YYYY-MM-DD (UTC). */
function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Aeropuertos de cada código de ciudad conocido (BUE → AEP, EZE), orden alfabético. */
const CITY_AIRPORTS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const [airport, city] of Object.entries(AIRPORT_CITY)) (out[city] ??= []).push(airport);
  for (const k of Object.keys(out)) out[k].sort();
  return out;
})();

/** Expande códigos de ciudad a sus aeropuertos, sin duplicados ni orden alterado. */
export function expandCityCodes(codes: string[]): string[] {
  const out: string[] = [];
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    for (const c of CITY_AIRPORTS[code] ?? [code]) if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** "2027-01-05" → "05/01". */
function ddmm(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/**
 * Estima las llamadas a Ignav de una búsqueda "search" puntual, con la MISMA
 * fórmula de combinaciones que [SearchForm.tsx] (origins × destinations × días de
 * flex). Sin flex (un plan puntual) ≈ origins × destinations.
 */
function searchCombos(origins: number, destinations: number): number {
  return Math.max(1, origins) * Math.max(1, destinations);
}

/**
 * Planifica la búsqueda a partir de la intención confirmada. Determinista.
 */
export function planSearch(intent: QuoteIntent, agency: AgencyDefaults): SearchPlan {
  const origins = intent.route?.origins ?? [];
  const destinations = intent.route?.destinations ?? [];
  const pax = intent.passengers;
  const start = intent.dateWindow?.start;
  const nights = intent.nightsRange;
  const maxStops = intent.preferences?.constraints?.maxStops ?? null;

  const flight: PlannedFlightSearch = {
    origins,
    destinations,
    departureDate: start ?? "",
    adults: pax?.adults ?? 1,
    children: pax?.children ?? 0,
    infantsInSeat: pax?.infantsInSeat ?? 0,
    infantsOnLap: pax?.infantsOnLap ?? 0,
    cabinClass: "economy",
    maxStops,
    market: agency.market,
  };

  // Forma: month si hay ventana + rango de noches; days si es solo ida con una ventana
  // de más de un día; si no, search puntual.
  const windowDays = intent.dateWindow?.windowDays ?? 1;
  const shape: SearchPlan["shape"] = start && nights ? "month" : start && windowDays > 1 ? "days" : "search";

  if (shape === "month" && start && nights) {
    flight.windowDays = intent.dateWindow?.windowDays ?? 30;
    flight.nightsMin = nights.min;
    flight.nightsMax = nights.max;
  }

  // Ignav busca por aeropuerto: una ciudad con varios (BUE) se busca en todos.
  const notices: string[] = [];
  if (shape !== "month") {
    const cities = [...origins, ...destinations].map((c) => c.trim().toUpperCase()).filter((c) => CITY_AIRPORTS[c]);
    if (cities.length) notices.push(`${cities.map((c) => `${c} = ${CITY_AIRPORTS[c].join(" + ")}`).join(", ")}.`);
    flight.origins = expandCityCodes(origins);
    flight.destinations = expandCityCodes(destinations);
  }
  const pairs = Math.max(1, flight.origins.length) * Math.max(1, flight.destinations.length);

  // Solo ida con ventana: una búsqueda por fecha (dentro del tope de combinaciones).
  let truncatedFrom: number | null = null;
  if (shape === "days" && start) {
    const maxDates = Math.max(1, Math.floor(DEFAULT_COMBO_CAP / pairs));
    const n = Math.min(windowDays, maxDates);
    if (n < windowDays) truncatedFrom = windowDays;
    const dates = Array.from({ length: n }, (_, i) => shiftDate(start, i));
    flight.departureDates = dates;
    flight.windowDays = n;
    notices.unshift(
      `Solo ida: recorre las ${n} fechas (${ddmm(dates[0])}–${ddmm(dates[n - 1])}), una búsqueda por día` +
        (truncatedFrom ? `; recortado de ${truncatedFrom} días al tope de ${DEFAULT_COMBO_CAP} consultas.` : "."),
    );
  }

  // Qué falta para ejecutar: ruta (origen Y destino) + fecha.
  const missing: string[] = [];
  if (origins.length === 0 || destinations.length === 0) missing.push("ruta");
  if (!start) missing.push("fecha");
  const executable = missing.length === 0;

  // Hotel best-effort: destino + huéspedes. Fechas concretas solo si el viaje es
  // puntual (una sola noche-rango); en modo mes las fija el pick de celda.
  let hotel: PlannedHotelSearch | undefined;
  if (destinations.length > 0) {
    const guests = (pax?.adults ?? 1) + (pax?.children ?? 0);
    hotel = { destination: destinations[0], guests };
    if (start && nights && nights.min === nights.max) {
      hotel.checkIn = start;
      hotel.checkOut = shiftDate(start, nights.min);
    }
  }

  // Costo estimado en llamadas a Ignav.
  const estimatedCost =
    shape === "month"
      ? {
          ignavCalls: MONTH_TOP_K,
          // El plan es puro y no sabe qué fuente de exploración va a responder: con una
          // gratuita (Google Flights / ITA) solo se paga la verificación; con "Ignav neto"
          // cada celda es una consulta paga (hasta 40).
          note: `Modo mes: grilla de fechas + verificación de las ${MONTH_TOP_K} más baratas en Ignav. Si la exploración sale por Ignav neto, son hasta 40 consultas pagas.`,
        }
      : shape === "days"
        ? {
            ignavCalls: (flight.departureDates?.length ?? 1) * pairs,
            note:
              `${flight.departureDates?.length ?? 1} fechas × ${pairs} ${pairs === 1 ? "par" : "pares"} de aeropuertos, ` +
              `~${(flight.departureDates?.length ?? 1) * pairs} consultas a Ignav (una por día)` +
              (truncatedFrom ? `, recortado de ${truncatedFrom} días al tope de ${DEFAULT_COMBO_CAP}.` : "."),
          }
        : {
            ignavCalls: searchCombos(flight.origins.length, flight.destinations.length),
            note: `Búsqueda puntual: ~${searchCombos(flight.origins.length, flight.destinations.length)} consulta(s) a Ignav.`,
          };

  return { shape, executable, missing, flight, hotel, estimatedCost, notice: notices.length ? notices.join(" ") : null };
}
