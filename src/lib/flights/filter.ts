/**
 * Filtrado y orden de resultados de vuelos, del lado del cliente (instantáneo).
 * Función pura y testeable. Replica la idea de ITA Matrix de refinar la lista ya
 * traída sin volver a pegarle a la API.
 */

import type { FlightResult } from "./types";

export type FlightSortBy = "price" | "duration" | "departure";

/** Franja horaria del día (para filtrar por hora de salida/llegada). */
export type TimeSlot = "early" | "morning" | "afternoon" | "evening";

/** Ventanas [inicioMin, finMin) de cada franja, en minutos desde medianoche. */
export const TIME_SLOTS: Record<TimeSlot, [number, number]> = {
  early: [0, 360], // 00:00–06:00
  morning: [360, 720], // 06:00–12:00
  afternoon: [720, 1080], // 12:00–18:00
  evening: [1080, 1440], // 18:00–24:00
};

/** Etiquetas legibles de las franjas horarias (para la UI). */
export const TIME_SLOT_LABELS: Record<TimeSlot, string> = {
  early: "Madrugada",
  morning: "Mañana",
  afternoon: "Tarde",
  evening: "Noche",
};

export interface FlightFilterState {
  /** Máximo de escalas por tramo (null = sin límite). */
  maxStops: number | null;
  /** Aerolíneas a incluir (matchea el carrier de ida o de vuelta). Vacío = todas. */
  airlines: string[];
  /** Precio máximo (null = sin límite). */
  maxPrice: number | null;
  /** Duración total máxima (ida + vuelta) en minutos, null = sin límite. */
  maxDurationMinutes: number | null;
  /** Franjas horarias permitidas para la SALIDA de la ida. [] = todas. */
  departureSlots: TimeSlot[];
  /** Franjas horarias permitidas para la LLEGADA de la ida. [] = todas. */
  arrivalSlots: TimeSlot[];
  /** Excluir itinerarios que requieren autoconexión. */
  noSelfTransfer: boolean;
  /** Sólo itinerarios con carry-on incluido. */
  requireCarryOn: boolean;
  /** Sólo itinerarios con equipaje en bodega incluido. */
  requireCheckedBag: boolean;
  /** Sólo itinerarios reservables (oculta los precios de referencia). */
  bookableOnly: boolean;
  sortBy: FlightSortBy;
  sortOrder: "asc" | "desc";
}

export const defaultFilterState: FlightFilterState = {
  maxStops: null,
  airlines: [],
  maxPrice: null,
  maxDurationMinutes: null,
  departureSlots: [],
  arrivalSlots: [],
  noSelfTransfer: false,
  requireCarryOn: false,
  requireCheckedBag: false,
  bookableOnly: false,
  sortBy: "price",
  sortOrder: "asc",
};

/** Duración total del itinerario (ida + vuelta) en minutos, para ordenar/filtrar. */
function totalDuration(r: FlightResult): number {
  const out = r.outbound.durationMinutes ?? 0;
  const inn = r.inbound?.durationMinutes ?? 0;
  return out + inn;
}

/** Hora de salida del tramo de ida (timestamp), para ordenar. */
function departureTs(r: FlightResult): number {
  const t = Date.parse(`${r.outbound.segments[0]?.departsAt ?? ""}Z`);
  return Number.isNaN(t) ? Infinity : t;
}

/** Minutos desde medianoche (hora local) de un ISO "YYYY-MM-DDTHH:MM…". */
export function minutesOfDay(iso: string): number | null {
  const t = (iso || "").split("T")[1];
  if (!t) return null;
  const [h, m] = t.slice(0, 5).split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

/** ¿El minuto-del-día cae en alguna de las franjas seleccionadas? ([] = sí, todas). */
function inAnySlot(min: number | null, slots: TimeSlot[]): boolean {
  if (slots.length === 0) return true;
  if (min == null) return false;
  return slots.some((s) => {
    const [a, b] = TIME_SLOTS[s];
    return min >= a && min < b;
  });
}

/** Lista de aerolíneas presentes (ida y vuelta), para poblar el filtro. */
export function availableAirlines(results: FlightResult[]): string[] {
  const set = new Set<string>();
  for (const r of results) {
    if (r.outbound.carrier) set.add(r.outbound.carrier);
    if (r.inbound?.carrier) set.add(r.inbound.carrier);
  }
  return [...set].sort();
}

/** Cantidad de filtros activos (para el badge "N filtros" y el botón limpiar). */
export function activeFilterCount(f: FlightFilterState): number {
  let n = 0;
  if (f.maxStops != null) n++;
  if (f.maxPrice != null) n++;
  if (f.airlines.length) n++;
  if (f.maxDurationMinutes != null) n++;
  if (f.departureSlots.length) n++;
  if (f.arrivalSlots.length) n++;
  if (f.noSelfTransfer) n++;
  if (f.requireCarryOn) n++;
  if (f.requireCheckedBag) n++;
  if (f.bookableOnly) n++;
  return n;
}

/** Aplica filtros y orden a la lista de resultados. */
export function filterAndSortFlights(
  results: FlightResult[],
  f: FlightFilterState,
): FlightResult[] {
  const filtered = results.filter((r) => {
    if (f.maxStops != null) {
      if (r.outbound.stops > f.maxStops) return false;
      if (r.inbound && r.inbound.stops > f.maxStops) return false;
    }
    if (f.maxPrice != null && r.price > f.maxPrice) return false;

    if (f.airlines.length > 0) {
      const carriers = [r.outbound.carrier, r.inbound?.carrier].filter(
        Boolean,
      ) as string[];
      if (!carriers.some((c) => f.airlines.includes(c))) return false;
    }

    if (f.maxDurationMinutes != null && totalDuration(r) > f.maxDurationMinutes) {
      return false;
    }

    const depMin = minutesOfDay(r.outbound.segments[0]?.departsAt ?? "");
    if (!inAnySlot(depMin, f.departureSlots)) return false;

    const lastSeg = r.outbound.segments[r.outbound.segments.length - 1];
    const arrMin = minutesOfDay(lastSeg?.arrivesAt ?? "");
    if (!inAnySlot(arrMin, f.arrivalSlots)) return false;

    if (f.noSelfTransfer && r.requiresSelfTransfer) return false;
    if (f.requireCarryOn && !(r.bags?.carryOn && r.bags.carryOn > 0)) return false;
    if (f.requireCheckedBag && !(r.bags?.checked && r.bags.checked > 0)) return false;
    if (f.bookableOnly && !r.bookable) return false;

    return true;
  });

  const dir = f.sortOrder === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    if (f.sortBy === "price") cmp = a.price - b.price;
    else if (f.sortBy === "duration") cmp = totalDuration(a) - totalDuration(b);
    else cmp = departureTs(a) - departureTs(b);
    return cmp * dir;
  });

  return filtered;
}
