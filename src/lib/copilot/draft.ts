/**
 * Borrador de cotización del copiloto (Fase 4, T4.6): Económica / Equilibrada / Cómoda.
 *
 * Reglas de la usuaria:
 *  - El agente ARMA el borrador; nunca lo aplica: vuelve como cambio pendiente que la
 *    vendedora confirma con un clic. Nunca reserva.
 *  - Neto, markup y venta se calculan acá con las MISMAS funciones que la cotización
 *    (`itemFromFlight` + `optionTotals`): lo que muestra el borrador es lo que queda.
 *  - Solo entran tarifas reservables: un precio de referencia (ITA/Google) no se vende.
 *
 * PURO. `applyDraft` lleva el borrador a la sesión v2 con el reducer de siempre
 * (ADD_OPTION / RENAME_OPTION / ADD_ITEM / SET_ITEM_MARKUP), así queda testeable y con
 * deshacer (la sesión anterior entera).
 */

import type { FlightResult } from "@/lib/flights/types";
import { DEFAULT_PAX, itemFromFlight } from "@/lib/quote/v2/items";
import { quoteReducerV2 } from "@/lib/quote/v2/reducer";
import { effectiveMarkup, optionTotals } from "@/lib/quote/v2/selectors";
import type { Pax, QuoteActionV2, QuoteOption, QuoteSessionV2 } from "@/lib/quote/v2/types";
import { DEFAULT_RESEARCH_BUDGET } from "@/lib/quote/researchBudget";
import { sortRows } from "./query";
import { findOffer, findSearch, rowsOf, type FlightRow, type QuoteSearchState } from "./state";
import { TIER_LABEL, type DraftTierKey } from "./presentation";

export const DRAFT_TIERS: DraftTierKey[] = ["economica", "equilibrada", "comoda"];

export interface DraftOption {
  tier: DraftTierKey;
  label: string;
  /** Id estable del itinerario (el que cita el agente). */
  itineraryId: string;
  searchId: string;
  /** Cuándo se cotizó (ISO). */
  pricedAt: string;
  provider: string;
  /** "TUC → AEP · 03/01 · 1 escala". */
  summary: string;
  netUsd: number;
  markupPercent: number;
  sellUsd: number;
  marginUsd: number;
  /** Markup pedido explícitamente (override del ítem). */
  markupOverride?: number;
}

export type DraftError = { code: "not_found" | "reference" | "no_offer" | "no_price"; message: string };

/** "Cómoda": menos escalas, escala más corta, menos horas; desempata el precio. */
function comfortSort(rows: FlightRow[]): FlightRow[] {
  const v = (x: number | null) => (x === null ? Infinity : x);
  return [...rows].sort(
    (a, b) =>
      a.stops - b.stops ||
      v(a.longestLayoverMinutes) - v(b.longestLayoverMinutes) ||
      v(a.durationMinutes) - v(b.durationMinutes) ||
      v(a.priceUsd) - v(b.priceUsd) ||
      (a.id < b.id ? -1 : 1),
  );
}

/** Las filas que pueden entrar a una cotización: reservables, con precio y con la oferta guardada. */
export function draftableRows(state: QuoteSearchState): FlightRow[] {
  return rowsOf(state).filter((r) => r.source === "bookable" && r.priceUsd !== null && !!findOffer(state, r.id));
}

/**
 * El itinerario de cada nivel, determinista y sin repetir si hay con qué:
 * Económica = el más barato; Cómoda = el más cómodo; Equilibrada = mejor precio/calidad.
 */
export function pickTiers(state: QuoteSearchState): Partial<Record<DraftTierKey, string>> {
  const rows = draftableRows(state);
  if (!rows.length) return {};
  const used = new Set<string>();
  const first = (list: FlightRow[]) => (list.find((r) => !used.has(r.id)) ?? list[0])?.id;
  const out: Partial<Record<DraftTierKey, string>> = {};
  out.economica = first(sortRows(rows, { by: "cheapest" }));
  used.add(out.economica!);
  out.comoda = first(comfortSort(rows));
  used.add(out.comoda!);
  out.equilibrada = first(sortRows(rows, { by: "bestValue" }));
  return out;
}

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** "EZE → MAD · 15/03 · 10:00 · directo · IB": la etiqueta corta de un itinerario. */
export function summaryOf(r: FlightRow): string {
  const stops = r.stops === 0 ? "directo" : `${r.stops} escala${r.stops > 1 ? "s" : ""}${r.returnDate ? " por tramo" : ""}`;
  const dates = r.returnDate ? `${dm(r.departureDate)}–${dm(r.returnDate)}` : dm(r.departureDate);
  return `${r.origin} → ${r.destination} · ${dates} · ${r.departureTime} · ${stops} · ${r.carriers.join("/")}`;
}

/** Ítem + totales con las funciones de la cotización (lo que se ve = lo que queda). */
function priced(offer: FlightResult, pax: Pax, optionMarkup: number, override?: number) {
  const item = itemFromFlight(offer, { pax, optionMarkup });
  if (override !== undefined) item.markupPercent = override;
  const option: QuoteOption = { id: "draft", label: "draft", items: [item], markupPercent: optionMarkup, rounding: 0 };
  const t = optionTotals(option);
  return { item, netUsd: t.netUsd, sellUsd: t.sellUsd, marginUsd: t.marginUsd, markupPercent: effectiveMarkup(item, option) };
}

/** Una opción del borrador (o por qué no se puede). */
export function draftOption(
  state: QuoteSearchState,
  tier: DraftTierKey,
  opts: { itineraryId?: string; pax?: Pax; optionMarkup: number; markupPercent?: number },
): { ok: true; option: DraftOption } | { ok: false; error: DraftError } {
  const id = opts.itineraryId ?? pickTiers(state)[tier];
  if (!id) return { ok: false, error: { code: "not_found", message: "No hay tarifas reservables cargadas para armar el borrador: primero hay que buscar." } };
  const row = rowsOf(state).find((r) => r.id === id);
  if (!row) return { ok: false, error: { code: "not_found", message: `No existe el itinerario ${id} en lo buscado.` } };
  if (row.source !== "bookable") {
    return { ok: false, error: { code: "reference", message: `${id} es un precio de REFERENCIA (${row.provider}): no se vende. Elegí una tarifa reservable.` } };
  }
  const offer = findOffer(state, id);
  if (!offer) return { ok: false, error: { code: "no_offer", message: `La oferta de ${id} no quedó guardada: volvé a buscarla.` } };
  if (row.priceUsd === null) return { ok: false, error: { code: "no_price", message: `${id} no tiene precio en USD.` } };
  const p = priced(offer, opts.pax ?? DEFAULT_PAX, opts.optionMarkup, opts.markupPercent);
  return {
    ok: true,
    option: {
      tier,
      label: TIER_LABEL[tier],
      itineraryId: id,
      searchId: row.searchId,
      pricedAt: findSearch(state, row.searchId)?.at ?? offer.fetchedAt ?? "",
      provider: row.provider,
      summary: summaryOf(row),
      netUsd: p.netUsd,
      markupPercent: p.markupPercent,
      sellUsd: p.sellUsd,
      marginUsd: p.marginUsd,
      ...(opts.markupPercent !== undefined ? { markupOverride: opts.markupPercent } : {}),
    },
  };
}

/** Las tres alternativas de una (lo que propone el copiloto al terminar una búsqueda). */
export function draftAlternatives(state: QuoteSearchState, opts: { pax?: Pax; optionMarkup: number }): DraftOption[] {
  const out: DraftOption[] = [];
  for (const tier of DRAFT_TIERS) {
    const r = draftOption(state, tier, opts);
    if (r.ok) out.push(r.option);
  }
  return out;
}

/** Horas desde que se cotizó (null si no se sabe). */
export function priceAgeHours(pricedAt: string, now: string): number | null {
  const a = Date.parse(pricedAt);
  const b = Date.parse(now);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, (b - a) / 3_600_000) : null;
}

/** Opciones del borrador cuyo precio venció (más viejo que el TTL). */
export function staleDraftOptions(options: DraftOption[], now: string, ttlHours: number): DraftOption[] {
  return options.filter((o) => {
    const age = priceAgeHours(o.pricedAt, now);
    return age === null || age > ttlHours;
  });
}

/** TTL por defecto de un precio antes de cerrar la cotización (horas). */
export const DEFAULT_PRICE_TTL_HOURS = 6;

/** Lo que cuesta re-verificar un precio (una búsqueda acotada de Ignav, US$). */
export const REVERIFY_USD = (DEFAULT_RESEARCH_BUDGET.costPerCallUsd as Record<string, number>).ignav ?? 0.002;

/**
 * Lleva el borrador a la cotización: una opción por alternativa (la activa si está
 * vacía, si no una nueva), con su nombre, el vuelo y el markup. `offers` permite
 * pasar la oferta re-verificada en lugar de la guardada. Devuelve también las
 * acciones del reducer en orden: la UI las despacha tal cual (no reemplaza la sesión,
 * así no pisa el hilo ni el dataset que cambian en el mismo clic).
 */
export function applyDraft(
  session: QuoteSessionV2,
  state: QuoteSearchState,
  options: DraftOption[],
  offers: Record<string, FlightResult> = {},
): { session: QuoteSessionV2; actions: QuoteActionV2[]; applied: string[]; skipped: string[] } {
  let s = session;
  const actions: QuoteActionV2[] = [];
  const run = (a: QuoteActionV2) => {
    actions.push(a);
    s = quoteReducerV2(s, a);
  };
  const applied: string[] = [];
  const skipped: string[] = [];
  const pax = session.intent.passengers ?? session.pax ?? DEFAULT_PAX;
  for (const o of options) {
    const offer = offers[o.itineraryId] ?? findOffer(state, o.itineraryId);
    if (!offer) {
      skipped.push(o.label);
      continue;
    }
    const active = s.options.find((x) => x.id === s.activeOptionId) ?? s.options[0];
    const reuse = applied.length === 0 && active.items.length === 0;
    if (!reuse) run({ type: "ADD_OPTION" });
    const target = s.options.find((x) => x.id === s.activeOptionId) ?? s.options[0];
    run({ type: "RENAME_OPTION", optionId: target.id, label: o.label });
    const item = itemFromFlight(offer, { pax, optionMarkup: target.markupPercent, now: offer.fetchedAt });
    run({ type: "ADD_ITEM", item, optionId: target.id, mode: "replace-kind" });
    if (o.markupOverride !== undefined) run({ type: "SET_ITEM_MARKUP", itemId: item.id, percent: o.markupOverride, optionId: target.id });
    applied.push(o.label);
  }
  return { session: s, actions, applied, skipped };
}
