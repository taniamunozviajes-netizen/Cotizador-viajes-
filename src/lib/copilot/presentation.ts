/**
 * Lo que el hilo del copiloto MUESTRA de un turno del agente (Fase 4), calculado de
 * forma determinista a partir de las tools que corrieron y del estado:
 *
 *  - `rankingsFromCalls`: las tarjetas de opciones (T4.3), un ranking por consulta
 *    ("Escalas más cortas", "Más barato"…), con la fuente de cada precio;
 *  - `buildWhy`: el "ver por qué" (T4.5): criterios cumplidos o no, fuente de cada
 *    precio citado y supuestos;
 *  - `nearbySaving`: la iniciativa de ahorro cercano (T4.7) con datos ya cargados;
 *  - `stepLabel`: el texto de cada paso del plan en vivo (T4.4).
 *
 * PURO: no habla con la red ni con el modelo. Nada de esto lo redacta la IA, así que
 * ningún número de las tarjetas puede ser inventado.
 */

import type { Layover } from "@/lib/flights/itinerary";
import { compileFilter, filterFromRequirements, type CompactRow } from "./query";
import { perPerson, rowPax } from "./pricing";
import { findRow, findSearch, rowsOf, type FlightRow, type PriceSource, type QuoteSearchState, type Requirement, type RequirementCriterion } from "./state";

// ---------------------------------------------------------------- tarjetas

/** Una fila de tarjeta: la fila compacta + la duración de cada escala + cuándo se cotizó. */
export interface OptionRow extends CompactRow {
  layovers: Layover[];
  /** Id del resultado del proveedor (para agregarlo a la cotización). */
  offerId: string;
  searchId: string;
  /** Cuándo se obtuvo el precio (ISO, el de la búsqueda). */
  pricedAt: string;
  /** `priceUsd` es el TOTAL del grupo; esto, por persona, con los pasajeros que pagan. */
  perPersonUsd: number | null;
  pax: number;
  /**
   * El MISMO vuelo en la otra fuente (referencia ↔ reservable), si se buscó: así la
   * tarjeta muestra los dos precios, cada uno con su rótulo. Nunca se mezclan.
   */
  twin?: TwinPrice | null;
}

/** El mismo itinerario visto en otra fuente. */
export interface TwinPrice {
  id: string;
  provider: string;
  source: PriceSource;
  priceUsd: number | null;
  perPersonUsd: number | null;
  /** ISO: cuándo se obtuvo ese precio. */
  at: string;
}

export interface Ranking {
  /** Criterio ("shortestLayover", "cheapest", "compare"…). */
  key: string;
  title: string;
  rows: OptionRow[];
}

/** Filas por ranking en las tarjetas (lo demás sigue en query_flights). */
export const ROWS_PER_RANKING = 3;
/** Rankings por turno que se muestran lado a lado. */
export const MAX_RANKINGS = 3;

const RANKING_TITLES: Record<string, string> = {
  cheapest: "Más barato",
  priceUsd: "Más barato",
  shortestLayover: "Escalas más cortas",
  longestLayoverMinutes: "Escalas más cortas",
  fastest: "Más rápido",
  durationMinutes: "Más rápido",
  bestValue: "Mejor precio/calidad",
  bestSchedule: "Mejores horarios",
  bestOverall: "Mejor en general",
  stops: "Menos escalas",
  departureDate: "Por fecha",
  departureTime: "Por hora de salida",
  arrivalTime: "Por hora de llegada",
  compare: "Comparación",
  search: "Lo que encontré",
};

export function rankingTitle(key: string): string {
  return RANKING_TITLES[key] ?? `Ordenado por ${key}`;
}

export function optionRow(r: FlightRow, pricedAt: string, pax = 1): OptionRow {
  return {
    id: r.id,
    source: r.source,
    provider: r.provider,
    priceUsd: r.priceUsd,
    departureDate: r.departureDate,
    returnDate: r.returnDate,
    departureTime: r.departureTime,
    arrivalTime: r.arrivalTime,
    route: `${r.origin}-${r.destination}`,
    stops: r.stops,
    via: r.layovers.map((l) => l.airport).filter(Boolean),
    longestLayoverMinutes: r.longestLayoverMinutes,
    durationMinutes: r.durationMinutes,
    carriers: r.carriers,
    checkedBags: r.checkedBags,
    layovers: r.layovers,
    offerId: r.offerId,
    searchId: r.searchId,
    pricedAt,
    perPersonUsd: r.priceUsd === null ? null : perPerson(r.priceUsd, pax),
    pax,
  };
}

/**
 * El mismo itinerario en la OTRA fuente (si es referencia, su tarifa de Ignav; si es
 * reservable, la referencia más barata). Lo más reciente gana entre reservables.
 */
export function twinOf(state: QuoteSearchState, r: FlightRow, fallbackPax = 1): TwinPrice | null {
  if (!r.itineraryHash) return null;
  let best: FlightRow | null = null;
  for (const x of rowsOf(state)) {
    if (x.itineraryHash !== r.itineraryHash || x.source === r.source || x.priceUsd === null) continue;
    if (!best) best = x;
    else if (x.source === "reference" ? x.priceUsd < (best.priceUsd ?? Infinity) : (findSearch(state, x.searchId)?.at ?? "") >= (findSearch(state, best.searchId)?.at ?? "")) best = x;
  }
  if (!best) return null;
  const pax = rowPax(state, best, fallbackPax);
  return {
    id: best.id,
    provider: best.provider,
    source: best.source,
    priceUsd: best.priceUsd,
    perPersonUsd: best.priceUsd === null ? null : perPerson(best.priceUsd, pax),
    at: findSearch(state, best.searchId)?.at ?? "",
  };
}

/** La fila de tarjeta de un id del dataset (null si ya no está). */
export function optionRowOf(state: QuoteSearchState, id: string, fallbackPax = 1): OptionRow | null {
  const r = findRow(state, id);
  if (!r) return null;
  return { ...optionRow(r, findSearch(state, r.searchId)?.at ?? "", rowPax(state, r, fallbackPax)), twin: twinOf(state, r, fallbackPax) };
}

interface CallLike {
  name: string;
  args: unknown;
  ok: boolean;
  output?: unknown;
}

const idsOf = (list: unknown): string[] =>
  Array.isArray(list) ? list.map((x) => (x as { id?: unknown })?.id).filter((x): x is string => typeof x === "string") : [];

/**
 * Las tarjetas de un turno: una por consulta ordenada (query_flights), la comparación
 * (compare_options) y, si no hubo ninguna, lo que trajo la búsqueda. Si la misma
 * consulta se repitió, gana la última. Agrupadas (`groupBy`) no son un ranking.
 */
export function rankingsFromCalls(calls: CallLike[], state: QuoteSearchState, fallbackPax = 1): Ranking[] {
  const byKey = new Map<string, string[]>();
  for (const c of calls) {
    if (!c.ok) continue;
    const out = (c.output ?? {}) as Record<string, unknown>;
    const args = (c.args ?? {}) as Record<string, unknown>;
    if (c.name === "query_flights" && !args.groupBy) {
      const by = ((args.sort ?? {}) as { by?: string }).by ?? "cheapest";
      const key = by === "priceUsd" ? "cheapest" : by === "longestLayoverMinutes" ? "shortestLayover" : by;
      byKey.delete(key);
      byKey.set(key, idsOf(out.top));
    } else if (c.name === "compare_options") {
      byKey.delete("compare");
      byKey.set("compare", idsOf(out.options));
    }
  }
  if (byKey.size === 0) {
    const search = [...calls].reverse().find((c) => c.ok && c.name === "search_flights");
    if (search) byKey.set("search", idsOf((search.output as { top?: unknown })?.top));
  }
  const out: Ranking[] = [];
  for (const [key, ids] of byKey) {
    const rows = ids
      .slice(0, key === "compare" ? 6 : ROWS_PER_RANKING)
      .map((id) => optionRowOf(state, id, fallbackPax))
      .filter((r): r is OptionRow => r !== null);
    if (rows.length) out.push({ key, title: rankingTitle(key), rows });
  }
  return out.slice(-MAX_RANKINGS);
}

// ---------------------------------------------------------------- por qué

export interface WhyCriterion {
  label: string;
  strength: "constraint" | "preference";
  /** Ids citados que cumplen / que no. */
  met: string[];
  failed: string[];
}

export interface WhyPrice {
  id: string;
  /** Total del grupo. */
  priceUsd: number | null;
  perPersonUsd: number | null;
  pax: number;
  source: PriceSource;
  provider: string;
  /** ISO: cuándo se cotizó. */
  at: string;
}

export interface WhyInfo {
  criteria: WhyCriterion[];
  prices: WhyPrice[];
  assumptions: string[];
}

export function criterionLabel(c: RequirementCriterion): string {
  switch (c.kind) {
    case "maxPriceUsd":
      return `hasta US$ ${c.value} ${c.per === "person" ? "por persona" : "en total"}`;
    case "maxStops":
      return c.value === 0 ? "sin escalas" : `máx. ${c.value} escala${c.value > 1 ? "s" : ""}`;
    case "maxLayoverMinutes":
      return `escalas de hasta ${Math.round((c.value / 60) * 10) / 10} h`;
    case "departureTime":
      return `salida entre ${c.from} y ${c.to}`;
    case "departureWeekdays":
      return `sale ${c.days.map((d) => ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][d]).join(", ")}`;
    case "airlines":
      return [c.include?.length ? `con ${c.include.join("/")}` : "", c.exclude?.length ? `sin ${c.exclude.join("/")}` : ""]
        .filter(Boolean)
        .join(", ");
    case "checkedBag":
      return "con valija despachada";
  }
}

/**
 * El "por qué" de una respuesta: para cada requisito del pedido, qué opciones citadas
 * lo cumplen; la fuente y la fecha de cada precio citado; los supuestos vigentes.
 * Vacío (null) si no hay nada que explicar.
 */
export function buildWhy(state: QuoteSearchState, citedIds: string[], extraAssumptions: string[] = [], payingPax = 1): WhyInfo | null {
  const rows = [...new Set(citedIds)].map((id) => findRow(state, id)).filter((r): r is FlightRow => !!r).slice(0, 6);
  const criteria: WhyCriterion[] = state.intent.requirements.map((req: Requirement) => {
    const test = compileFilter(filterFromRequirements([{ ...req, strength: "constraint" }]), payingPax);
    return {
      label: req.text?.trim() || criterionLabel(req.criterion),
      strength: req.strength,
      met: rows.filter(test).map((r) => r.id),
      failed: rows.filter((r) => !test(r)).map((r) => r.id),
    };
  });
  const prices: WhyPrice[] = rows.map((r) => {
    const pax = rowPax(state, r, payingPax);
    return {
      id: r.id,
      priceUsd: r.priceUsd,
      perPersonUsd: r.priceUsd === null ? null : perPerson(r.priceUsd, pax),
      pax,
      source: r.source,
      provider: r.provider,
      at: findSearch(state, r.searchId)?.at ?? "",
    };
  });
  const assumptions = [
    ...new Set([...state.intent.assumptions.filter((a) => !a.confirmed).map((a) => a.text), ...extraAssumptions].map((t) => t.trim()).filter(Boolean)),
  ];
  if (!criteria.length && !prices.length && !assumptions.length) return null;
  return { criteria, prices, assumptions };
}

// ---------------------------------------------------------------- ahorro cercano

export interface NearbySaving {
  /** La opción que se miraba. */
  anchorId: string;
  /** La alternativa más barata con la misma comodidad. */
  id: string;
  deltaUsd: number;
  /** "saliendo el 03/01", "desde AEP"… */
  reason: string;
  searchId: string;
}

/** Umbral por defecto de un ahorro que vale la pena avisar (US$). */
export const DEFAULT_SAVINGS_THRESHOLD_USD = 30;
/** Días de corrimiento que se consideran "cercanos". */
export const NEARBY_DAYS = 2;

const dayNum = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/**
 * ¿Hay algo parecido ya cargado (±1-2 días o el otro aeropuerto, misma fuente, igual o
 * menos escalas) que salga al menos `thresholdUsd` menos? Gratis: no busca nada.
 */
export function nearbySaving(state: QuoteSearchState, anchorId: string, thresholdUsd = DEFAULT_SAVINGS_THRESHOLD_USD): NearbySaving | null {
  const a = findRow(state, anchorId);
  if (!a || a.priceUsd === null) return null;
  const aDay = dayNum(a.departureDate);
  let best: { r: FlightRow; delta: number } | null = null;
  for (const r of rowsOf(state)) {
    if (r.id === a.id || r.priceUsd === null || r.source !== a.source || r.stops > a.stops) continue;
    if (Boolean(r.returnDate) !== Boolean(a.returnDate)) continue;
    const shift = dayNum(r.departureDate) - aDay;
    const otherAirport = r.origin !== a.origin || r.destination !== a.destination;
    if (Math.abs(shift) > NEARBY_DAYS || (shift === 0 && !otherAirport)) continue;
    const delta = a.priceUsd - r.priceUsd;
    if (delta + 1e-9 < thresholdUsd) continue;
    if (!best || delta > best.delta || (delta === best.delta && Math.abs(shift) < Math.abs(dayNum(best.r.departureDate) - aDay))) {
      best = { r, delta };
    }
  }
  if (!best) return null;
  const r = best.r;
  const parts: string[] = [];
  if (r.departureDate !== a.departureDate) parts.push(`saliendo el ${dm(r.departureDate)}`);
  if (r.origin !== a.origin) parts.push(`desde ${r.origin}`);
  if (r.destination !== a.destination) parts.push(`llegando a ${r.destination}`);
  return { anchorId: a.id, id: r.id, deltaUsd: Math.round(best.delta * 100) / 100, reason: parts.join(", "), searchId: a.searchId };
}

// ---------------------------------------------------------------- plan en vivo

const n = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const SOURCE_SHORT: Record<string, string> = { ita: "ITA", google: "Google", ignav: "Ignav" };
const list = (v: unknown) => (Array.isArray(v) ? v.join("·") : typeof v === "string" ? v : "");

/** Qué hace un paso del plan, en palabras de la vendedora. */
export function stepLabel(tool: string, rawArgs: unknown): string {
  const a = (rawArgs ?? {}) as Record<string, unknown>;
  switch (tool) {
    case "search_flights": {
      const dates = n(a.departureDates);
      const when = dates > 1 ? `${dates} fechas` : typeof a.departureDate === "string" ? dm(a.departureDate) : "";
      const src = (Array.isArray(a.sources) ? (a.sources as string[]) : ["ita", "google"]).map((x) => SOURCE_SHORT[x] ?? x).join(" + ");
      return `Buscar vuelos ${src} ${list(a.origins)} → ${list(a.destinations)}${when ? ` · ${when}` : ""}`;
    }
    case "explore_dates":
      return `Grilla de fechas ITA + Google ${list(a.origin)} → ${list(a.destination)}${a.windowDays ? ` · ${a.windowDays} días` : ""}`;
    case "price_calendar":
      return `Calendario ITA + Google ${list(a.origin)} → ${list(a.destination)} · ${typeof a.days === "number" ? a.days : 30} días`;
    case "confirm_bookable":
      return `Confirmar en Ignav ${n(a.ids)} ${n(a.ids) === 1 ? "opción" : "opciones"}`;
    case "run_research":
      return `Comparar ${n(a.destinations)} destinos`;
    case "verify_price":
      return "Re-verificar el precio";
    case "compare_markets":
      return "Comparar puntos de venta";
    case "compare_structures":
      return "Comparar ida y vuelta vs tramos";
    case "price_context":
      return "Contexto de precio";
    case "query_flights": {
      const by = ((a.sort ?? {}) as { by?: string }).by;
      if (a.groupBy) return `Resumir por ${String(a.groupBy)}`;
      return `Consultar: ${by ? rankingTitle(by).toLowerCase() : "filtrar"}`;
    }
    case "compare_options":
      return `Comparar ${n(a.ids)} opciones`;
    case "update_search":
      return "Proponer cambio del pedido";
    case "get_state":
      return "Leer la cotización";
    case "get_quote":
      return "Leer las opciones de la cotización";
    case "draft_quote_option":
      return `Borrador: ${TIER_LABEL[a.tier as DraftTierKey] ?? "opción"}`;
    case "set_markup":
      return "Proponer markup";
    case "ask_user":
      return "Preguntarte";
    default:
      return tool;
  }
}

export type DraftTierKey = "economica" | "equilibrada" | "comoda";
export const TIER_LABEL: Record<DraftTierKey, string> = { economica: "Económica", equilibrada: "Equilibrada", comoda: "Cómoda" };
