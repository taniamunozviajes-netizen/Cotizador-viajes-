/**
 * Precio TOTAL vs POR PERSONA, explícito (ajuste 2 de la eval de modelos): todo monto
 * que una tool le devuelve al modelo va como total del grupo (`totalUsd`) y por persona
 * (`perPersonUsd`), con los pasajeros que pagan (`pax`). Nunca un `priceUsd` suelto: en
 * la eval varios modelos decían "por persona" sobre el total.
 *
 * Los precios de los proveedores son SIEMPRE el total del grupo (los pasajeros con que
 * se buscó: `pricedPax` de la cotización). El dataset interno sigue guardando
 * `priceUsd` (= total); esto es solo la frontera hacia el modelo y las tarjetas.
 *
 * PURO.
 */

import { queryFlights, type CompactRow, type PriceStats, type StatsBySource } from "./query";
import type { FlightRow, QuoteSearchState, SearchRecord } from "./state";

type PaxLike = { adults?: unknown; children?: unknown; infantsInSeat?: unknown } | null | undefined;

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Pasajeros que pagan (los infantes en brazos no ocupan asiento). Mínimo 1. */
export function payingPax(p: PaxLike): number {
  if (!p) return 1;
  return Math.max(1, n(p.adults) + n(p.children) + n(p.infantsInSeat));
}

/** Pasajeros con que se buscó (parámetros de la búsqueda); si no están, los del pedido. */
export function searchPax(search: Pick<SearchRecord, "params"> | undefined, fallbackPax: number): number {
  const p = search?.params;
  if (p && typeof p.adults === "number") return payingPax(p as PaxLike);
  const intent = p?.intent as { passengers?: PaxLike } | undefined;
  if (intent?.passengers) return payingPax(intent.passengers);
  return Math.max(1, fallbackPax);
}

/** Pasajeros de una fila del dataset (los de su búsqueda). */
export function rowPax(state: QuoteSearchState, row: Pick<FlightRow, "searchId">, fallbackPax: number): number {
  return searchPax(state.searches.find((s) => s.id === row.searchId), fallbackPax);
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export const perPerson = (totalUsd: number, pax: number): number => round2(totalUsd / Math.max(1, pax));

export function splitPrice(totalUsd: number | null, pax: number): { totalUsd: number | null; perPersonUsd: number | null; pax: number } {
  return { totalUsd, perPersonUsd: totalUsd === null ? null : perPerson(totalUsd, pax), pax };
}

/** Mínimo de una búsqueda por fuente, en total del grupo y por persona (lo que leen el estado y get_state). */
export function searchMins(rows: FlightRow[], pax: number) {
  const p = queryFlights(rows, { limit: 1 }).prices;
  const pp = (v: number | undefined) => (v === undefined ? null : perPerson(v, pax));
  return {
    pax,
    minTotalUsd: { bookable: p.bookable?.min ?? null, reference: p.reference?.min ?? null },
    minPerPersonUsd: { bookable: pp(p.bookable?.min), reference: pp(p.reference?.min) },
  };
}

/** Fila del top para el modelo: `priceUsd` → `totalUsd` + `perPersonUsd` + `pax`. */
export function explicitRow(r: CompactRow, pax: number) {
  const { priceUsd, id, source, ...rest } = r;
  return { id, source, ...splitPrice(priceUsd, pax), ...rest };
}

/**
 * Estadísticas de precio para el modelo: los totales y, si hay un solo `pax`, por persona.
 * `brief` (los grupos de un mes): solo mín, mediana y máx, para no inflar el contexto.
 */
export function explicitStats(s: PriceStats | null, pax: number | null, brief = false) {
  if (!s) return null;
  const { count, ...all } = s;
  const vals: Partial<Omit<PriceStats, "count">> = brief ? { min: all.min, median: all.median, max: all.max } : all;
  const per = (f: (v: number) => number) =>
    Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, f(v as number)])) as Partial<Omit<PriceStats, "count">>;
  return { count, totalUsd: per((v) => v), perPersonUsd: pax === null ? null : per((v) => perPerson(v, pax)) };
}

export function explicitPrices(p: StatsBySource, pax: number | null, brief = false) {
  return { bookable: explicitStats(p.bookable, pax, brief), reference: explicitStats(p.reference, pax, brief) };
}

/** Montos que no son precios de un viaje (gasto, presupuesto, markup, cambio). */
const NOT_A_FARE = /cost|spen[dt]|budget|estimate|markup|percent|fx|rate/i;

/**
 * Recorre un resultado de tool y vuelve explícito cada monto en USD: `xUsd` →
 * `xTotalUsd` + `xPerPersonUsd` (`priceUsd` → `totalUsd` + `perPersonUsd`). Lo que ya es
 * un total o un "por persona" queda como está (`perPaxUsd` pasa a `perPersonUsd`). El
 * precio crudo en otra moneda (`price` + `currency` junto a `priceUsd`) se saca.
 */
export function explicitUsd(v: unknown, pax: number, depth = 0): unknown {
  if (depth > 10 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => explicitUsd(x, pax, depth + 1));
  const o = v as Record<string, unknown>;
  const hasUsd = "priceUsd" in o;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o)) {
    if (hasUsd && (k === "price" || k === "currency")) continue;
    if ((typeof x === "number" || x === null) && /Usd$/.test(k) && !NOT_A_FARE.test(k)) {
      if (/^perPax/i.test(k)) out.perPersonUsd = x;
      else if (/total|perPerson/i.test(k)) out[k] = x;
      else {
        const base = k === "priceUsd" ? "" : k.replace(/(Price)?Usd$/, "");
        out[base ? `${base}TotalUsd` : "totalUsd"] = x;
        out[base ? `${base}PerPersonUsd` : "perPersonUsd"] = x === null ? null : perPerson(x as number, pax);
      }
      continue;
    }
    out[k] = explicitUsd(x, pax, depth + 1);
  }
  return out;
}
