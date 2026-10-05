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
 *   - solo `dateWindow.start`       → forma "search": búsqueda puntual.
 *   - sin ruta o sin fecha          → plan NO ejecutable (falta confirmación humana).
 *
 * `estimatedCost` estima las llamadas a Ignav para mostrarlas ANTES de gastar
 * (el confirm de costo de la UI). No busca nada por sí mismo.
 */

import type { CabinClass } from "@/lib/flights/types";
import type { QuoteIntent } from "./session";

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
  shape: "month" | "search";
  /** false si falta ruta o fecha: no se puede disparar sin que el humano complete. */
  executable: boolean;
  /** Qué falta para poder ejecutar (para el confirm/chips de la UI). */
  missing: string[];
  flight: PlannedFlightSearch;
  hotel?: PlannedHotelSearch;
  /** Estimación de llamadas a Ignav (mostrar antes de gastar). */
  estimatedCost: { ignavCalls: number; note: string };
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

  // Forma: month si hay ventana + rango de noches; si no, search puntual.
  const shape: SearchPlan["shape"] = start && nights ? "month" : "search";

  if (shape === "month" && start && nights) {
    flight.windowDays = intent.dateWindow?.windowDays ?? 30;
    flight.nightsMin = nights.min;
    flight.nightsMax = nights.max;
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
      : {
          ignavCalls: searchCombos(origins.length, destinations.length),
          note: `Búsqueda puntual: ~${searchCombos(origins.length, destinations.length)} consulta(s) a Ignav.`,
        };

  return { shape, executable, missing, flight, hotel, estimatedCost };
}
