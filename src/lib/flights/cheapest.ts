/**
 * Loop de "fecha más barata".
 *
 * Ignav NO tiene endpoint nativo de calendario de precios, así que loopeamos
 * search_flights sobre un rango de fechas (±N días) y comparamos en nuestro
 * código. Ignav no tiene rate limit, así que disparamos en paralelo.
 *
 * Esta función es PURA respecto de la red: recibe el client por parámetro, lo
 * que la hace fácilmente testeable con un mock (sin llamadas HTTP reales).
 */

import type { FlightResult, FlightSearchParams, FlightsClient } from "./types";

/** Solo necesitamos la capacidad de búsqueda (no los links de reserva). */
export type FlightSearcher = Pick<FlightsClient, "search">;

/** Una entrada del ranking: la mejor opción para una fecha de ida dada. */
export interface CheapestDateEntry {
  /** Fecha de ida (YYYY-MM-DD). */
  date: string;
  /** Precio más barato encontrado para esa fecha. */
  cheapestPrice: number;
  currency: string;
  /** El itinerario más barato de esa fecha. */
  result: FlightResult;
}

export interface CheapestDatesResult {
  /** Ranking ordenado por precio ascendente. Solo fechas con resultados. */
  ranking: CheapestDateEntry[];
  /** Fechas que fallaron o no tuvieron resultados (para informar en la UI). */
  failedDates: string[];
}

/**
 * Suma/resta días a una fecha YYYY-MM-DD y devuelve YYYY-MM-DD.
 * Usa UTC para evitar corrimientos por zona horaria.
 */
export function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/**
 * Genera el rango de fechas de ida a evaluar: [base-rangeDays, base+rangeDays].
 * Si `returnDate` está presente, se desplaza la vuelta en la misma cantidad de
 * días para mantener la duración del viaje constante.
 */
export function buildDateRange(
  base: string,
  rangeDays: number,
): Array<{ offset: number; departureDate: string }> {
  const range: Array<{ offset: number; departureDate: string }> = [];
  for (let offset = -rangeDays; offset <= rangeDays; offset++) {
    range.push({ offset, departureDate: shiftDate(base, offset) });
  }
  return range;
}

/**
 * Busca la fecha más barata en un rango de ±rangeDays alrededor de
 * params.departureDate. Dispara todas las búsquedas en paralelo y tolera fallos
 * individuales (una fecha que falla no rompe el resto).
 */
export async function findCheapestDates(
  client: FlightSearcher,
  params: FlightSearchParams,
  rangeDays: number,
): Promise<CheapestDatesResult> {
  const range = buildDateRange(params.departureDate, rangeDays);

  const searches = range.map(({ offset, departureDate }) => {
    const searchParams: FlightSearchParams = {
      ...params,
      departureDate,
      // Si es round-trip, mantenemos la duración desplazando la vuelta igual.
      returnDate: params.returnDate
        ? shiftDate(params.returnDate, offset)
        : undefined,
    };
    return { departureDate, promise: client.search(searchParams) };
  });

  const settled = await Promise.allSettled(searches.map((s) => s.promise));

  const ranking: CheapestDateEntry[] = [];
  const failedDates: string[] = [];

  settled.forEach((outcome, i) => {
    const date = searches[i].departureDate;
    if (outcome.status === "rejected") {
      failedDates.push(date);
      return;
    }
    const results = outcome.value;
    if (!results.length) {
      failedDates.push(date);
      return;
    }
    // results ya viene ordenado por precio, pero no confiamos y buscamos el min.
    const cheapest = results.reduce((min, r) => (r.price < min.price ? r : min));
    ranking.push({
      date,
      cheapestPrice: cheapest.price,
      currency: cheapest.currency,
      result: cheapest,
    });
  });

  ranking.sort((a, b) => a.cheapestPrice - b.cheapestPrice);

  return { ranking, failedDates };
}
