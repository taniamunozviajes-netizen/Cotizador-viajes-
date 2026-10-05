/**
 * Modelo de DESCUBRIMIENTO por DURACIÓN (Fase 2).
 *
 * El caso real de la agencia no es "matriz fecha-ida × fecha-vuelta" sino:
 * *"salgo alrededor de tal fecha y me quedo entre N y M noches — mostrame la mejor
 * combinación del período"*. Por eso el átomo del calendario es
 *   (salida ∈ ventana) × (noches ∈ rango)  →  vuelta = salida + noches.
 *
 * Este módulo define ese modelo (una grilla salida×duración) y lo rellena con un
 * FlightSearcher inyectado (Ignav hoy; cuando LiteAPI matrix/gflights estén
 * disponibles se puede sumar un relleno nativo). Puro respecto de la red: el
 * `searcher` entra por parámetro (testeable). La duración queda EXPLÍCITA en el
 * dato, lista para el scoring y la IA futura.
 */

import { shiftDate, type FlightSearcher } from "./cheapest";
import type { FlightMatrixResult } from "./matrix";
import { DEFAULT_SCORE_WEIGHTS, flightQualityOf, scoreCell } from "./cellQuality";
import { throwIfAborted } from "./searchContext";
import type { FlightSearchParams, SearchContext } from "./types";
import { opportunitySignals } from "@/lib/scoring/opportunity";
import { todayInAgencyTz } from "@/lib/dates";

/**
 * Estado de una celda (Fase 3). Distingue "no hay vuelos" de "todavía no lo
 * calculé/obtuve", que hoy se veían igual (celda vacía) y confundían:
 *  - "priced":     tiene precio.
 *  - "empty":      se buscó y NO hay vuelos (o precio inválido).
 *  - "uncomputed": no se obtuvo dato (hueco del nativo / fuera del top-K). Distinto de "sin vuelos".
 */
export type CellState = "priced" | "empty" | "uncomputed";

/** Una celda de la grilla de descubrimiento: (salida, noches) → precio. */
export interface DiscoveryCell {
  /** Fecha de salida (YYYY-MM-DD) — eje de filas. */
  departureDate: string;
  /** Cantidad de noches (duración del viaje) — eje de columnas. */
  nights: number;
  /** Fecha de vuelta derivada (salida + noches). */
  returnDate: string;
  /** Precio más barato de esa combinación, o null si no hay/inválido. */
  price: number | null;
  currency: string | null;
  /** Estado de la celda (Fase 3). Default "priced"/"uncomputed" según haya precio. */
  state?: CellState;
  /** true si la moneda de la celda difiere de la moneda de la grilla (no comparable). */
  currencyMismatch?: boolean;
  // --- Campos opcionales de CALIDAD y PROCEDENCIA (contrato IA-ready) ----------
  // Fase 1 los deja `undefined`; los pueblan Fase 2 (señal de vuelo) y Fase 3
  // (multifuente + precio vendible). Se definen ya para no re-tipar después.
  /** Escalas del itinerario más barato de la celda. */
  stops?: number;
  /** Duración total (min) del itinerario más barato. */
  durationMinutes?: number | null;
  /** Contiene vuelo nocturno (como el ícono luna de ITA). */
  overnight?: boolean;
  /** Requiere autoconexión (self-transfer). */
  selfTransfer?: boolean;
  /**
   * Qué ES `price`: "reference" (exploración: sweep ITA / Google Flights) o
   * "sellable" (la grilla se armó buscando en una fuente vendible). Una grilla usa
   * UNA sola base (`DiscoveryGrid.priceBasis`): el calor y el mínimo no mezclan.
   */
  priceKind?: "reference" | "sellable";
  /** Precio VENDIBLE real (con markup) si se verificó con una fuente reservable. */
  priceSellable?: number | null;
  /** Vendible verificado en USD. Dato APARTE: no pisa `priceUsd` (la base de la grilla). */
  sellableUsd?: number | null;
  /** Moneda de `priceSellable`. */
  sellableCurrency?: string | null;
  /** Cuándo se verificó el vendible (ISO). */
  verifiedAt?: string;
  /** Fuente que produjo el precio de ESTA celda (provenance a nivel celda). */
  source?: string;
  /**
   * Precio de REFERENCIA (USD) de cada fuente que respondió para esta celda
   * (ej. `{ itamx: 881, gflights: 905 }`). `price` sale de acá según la BASE
   * elegida (`rebaseGrid`): por defecto, la más baja.
   */
  references?: Record<string, number>;
  /** De cuál de esas fuentes es el `price` que muestra la celda. */
  referenceSource?: string;
  /**
   * Precio normalizado a USD (base del sistema). Lo trae la fila (del FlightResult
   * ya anotado, o convertido en la ruta para sweeps). Es el valor con el que se
   * COMPARA y RANKEA. Si falta y la moneda no es USD → celda no comparable.
   */
  priceUsd?: number | null;
  /**
   * Confiabilidad del precio de la celda (Fase F0):
   *  - "confirmed": verificado con fuente reservable (top-K Ignav) → vendible real.
   *  - "estimated": referencia (sweep ITA/gflights) → orientativo, suele estar arriba.
   */
  confidence?: "estimated" | "confirmed";
  /**
   * Oportunidad (Fase 1): precio anormalmente bajo respecto de la ventana de la
   * grilla (≤ p25 y bien bajo la mediana). DISTINTO de "el más barato": marca una
   * anomalía buena, no el mínimo. Determinista (`scoring/opportunity`).
   */
  opportunity?: boolean;
}

/**
 * Con qué parámetros se consultó la grilla. Se muestra en pantalla para poder
 * comparar contra la web de la fuente con EXACTAMENTE lo mismo.
 */
export interface GridQuery {
  origin: string;
  destination: string;
  /** Mercado / punto de venta (país ISO-2) del pedido. */
  market: string;
  /** Ciudad de venta efectiva de ITA Matrix para ese mercado (ej. "NYC"). */
  itaSalesCity?: string;
  currency: string;
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap: number;
  cabinClass: string;
  /** null = cualquier cantidad de escalas. */
  maxStops: number | null;
}

/**
 * Qué pasó con cada fuente consultada para armar la grilla. Una referencia que no
 * respondió se MUESTRA: la grilla no cambia de base en silencio.
 */
export interface GridSourceAttempt {
  id: string;
  /** "ok" trajo precios · "empty" respondió sin precios · "failed" falló · "skipped" en pausa por fallas seguidas. */
  status: "ok" | "empty" | "failed" | "skipped";
  /** Código de la falla ("sidecar_unreachable", "blocked", "timeout"…). */
  code?: string;
  /** Mensaje para el vendedor. */
  message?: string;
  ms?: number | null;
  /** Celdas con precio que aportó. */
  cells?: number;
  /** Si respondió su respaldo pago en vez de la fuente directa (ej. "searchapi"). */
  via?: string;
}

export interface DiscoveryGrid {
  /** Fechas de salida (filas), en orden. */
  departureDates: string[];
  /** Opciones de noches (columnas), en orden ascendente. */
  nightsOptions: number[];
  /** Celdas de la grilla (una por par salida×noches). */
  cells: DiscoveryCell[];
  /** Mejor combinación de todo el período (null si nada tuvo precio). */
  cheapest: {
    departureDate: string;
    nights: number;
    returnDate: string;
    /** El MISMO número que muestra su celda (en la moneda de la celda). */
    price: number;
    currency?: string | null;
    priceUsd?: number | null;
  } | null;
  /**
   * Base de precios de la grilla: "reference" (exploración; las celdas verificadas
   * llevan su vendible como dato aparte) o "sellable" (todo vendible).
   */
  priceBasis?: "reference" | "sellable";
  /** Mejor precio VENDIBLE verificado (USD), si hay alguno. Dato aparte del mínimo. */
  cheapestSellable?: { departureDate: string; nights: number; returnDate: string; priceUsd: number } | null;
  /**
   * Mejor RELACIÓN precio/vuelo (menor score): puede diferir de `cheapest` cuando
   * la más barata tiene mala calidad (escalas/autoconexión/nocturno). null si no
   * hay señal de vuelo en ninguna celda (grilla solo-precio). Fase 2.
   */
  bestValue: { departureDate: string; nights: number; returnDate: string; price: number; score: number } | null;
  currency: string | null;
  /** Parámetros con los que se consultó (POS, moneda, pasajeros, escalas). */
  query?: GridQuery;
  /** Fuentes consultadas, en orden, con su resultado. */
  attempts?: GridSourceAttempt[];
  /** Fecha de salida base (la elegida). */
  baseDeparture: string;
  /** Cantidad de noches base (la elegida). */
  baseNights: number;
  /**
   * Fuente que rellenó la grilla: "ignav" (fan-out reservable real, loop pago),
   * y a futuro "liteapi"/"gflights" (matrix nativo reproyectado a duración).
   */
  source?: string;
}

/** Precio crudo por combinación (salida, noches) que devuelve el relleno. */
export interface DiscoveryPriceRow {
  departureDate: string;
  nights: number;
  price: number;
  currency?: string | null;
  // Señal de vuelo opcional (la traen las fuentes reservables; las de referencia
  // que solo dan precio, como el sweep gflights, la dejan sin definir hasta Fase 3).
  stops?: number;
  durationMinutes?: number | null;
  overnight?: boolean;
  selfTransfer?: boolean;
  source?: string;
  /** Precio normalizado a USD (del FlightResult anotado o convertido en la ruta). */
  priceUsd?: number | null;
  /** Confiabilidad: "confirmed" (reservable) | "estimated" (referencia). */
  confidence?: "estimated" | "confirmed";
  /** Qué es `price`. Si falta se deriva de `confidence` (confirmed → sellable). */
  priceKind?: "reference" | "sellable";
  /**
   * Precio vendible de la MISMA búsqueda (fan-out con base neta): la celda nace con
   * su referencia (neto) y su vendible (con margen), sin una segunda llamada.
   */
  sellable?: { price: number; priceUsd: number | null; currency: string | null; at: string };
}

/** Filas de referencia de UNA fuente (un barrido). */
export interface ReferenceRowSet {
  id: string;
  rows: DiscoveryPriceRow[];
}

const rowKey = (r: { departureDate: string; nights: number }) => `${r.departureDate}|${r.nights}`;

/**
 * Junta los barridos de varias fuentes de referencia, en ORDEN de preferencia:
 * cada celda toma el precio de la primera fuente que la trae (las siguientes
 * rellenan sus huecos) y conserva el USD de TODAS en `references`. Puro.
 */
export function mergeReferenceRows(sets: readonly ReferenceRowSet[]): {
  rows: DiscoveryPriceRow[];
  references: Map<string, Record<string, number>>;
} {
  const chosen = new Map<string, DiscoveryPriceRow>();
  const references = new Map<string, Record<string, number>>();
  for (const set of sets) {
    for (const r of set.rows) {
      if (!(r.price > 0)) continue;
      const key = rowKey(r);
      if (!chosen.has(key)) chosen.set(key, { ...r, source: r.source ?? set.id });
      const usd = typeof r.priceUsd === "number" ? r.priceUsd : (r.currency ?? "USD").toUpperCase() === "USD" ? r.price : null;
      if (usd === null) continue;
      const refs = references.get(key) ?? {};
      // Una fuente puede repetir la celda: vale su precio más bajo.
      refs[set.id] = refs[set.id] === undefined ? usd : Math.min(refs[set.id], usd);
      references.set(key, refs);
    }
  }
  return { rows: [...chosen.values()], references };
}

/** Cuelga en cada celda las referencias de todas las fuentes que la cotizaron. Puro. */
export function withCellReferences(
  grid: DiscoveryGrid,
  references: ReadonlyMap<string, Record<string, number>>,
): DiscoveryGrid {
  return {
    ...grid,
    cells: grid.cells.map((c) => {
      const refs = references.get(rowKey(c));
      return refs ? { ...c, references: refs } : c;
    }),
  };
}

/**
 * Diferencia relativa entre la referencia más alta y la más baja de una celda
 * (0.05 = 5 %), o null si la cotizó una sola fuente.
 */
export function referenceSpread(c: Pick<DiscoveryCell, "references">): number | null {
  const values = Object.values(c.references ?? {});
  if (values.length < 2) return null;
  const min = Math.min(...values);
  return min > 0 ? (Math.max(...values) - min) / min : null;
}

/**
 * A partir de qué diferencia entre fuentes se marca la celda. 15 %: Google suele
 * estar bastante por debajo de ITA (trae low-cost); con 5 % se marcaba toda la grilla.
 */
export const REFERENCE_SPREAD_FLAG = 0.15;

/**
 * Base de precios de una grilla con varias referencias: "lowest" (la más baja de
 * cada celda, default) o el id de UNA fuente ("itamx", "gflights").
 */
export type ReferenceBase = "lowest" | (string & {});

/** Fuentes de referencia que cotizaron alguna celda, en orden de aparición. */
export function referenceSourcesOf(grid: Pick<DiscoveryGrid, "cells">): string[] {
  const ids: string[] = [];
  for (const c of grid.cells) for (const id of Object.keys(c.references ?? {})) if (!ids.includes(id)) ids.push(id);
  return ids;
}

/**
 * Re-expresa la grilla sobre UNA base: cada celda con referencias pasa a mostrar
 * la más baja ("lowest") o la de la fuente pedida. Toda la grilla compara lo mismo
 * (mínimos y colores no mezclan criterios). Con una fuente como base, la celda que
 * esa fuente no cotizó queda sin precio de referencia (no se rellena con otra).
 * Las celdas sin `references` (grilla vendible, verificadas sin referencia) no
 * cambian. El vendible verificado no se toca. Puro.
 */
export function rebaseGrid(grid: DiscoveryGrid, base: ReferenceBase): DiscoveryGrid {
  if (!grid.cells.some((c) => c.references)) return grid;
  const cells = grid.cells.map<DiscoveryCell>((c) => {
    const entries = Object.entries(c.references ?? {});
    if (entries.length === 0) return c;
    const pick =
      base === "lowest"
        ? entries.reduce((min, e) => (e[1] < min[1] ? e : min))
        : entries.find(([id]) => id === base);
    if (!pick) {
      return { ...c, price: null, priceUsd: null, currency: null, referenceSource: undefined, state: "uncomputed" };
    }
    return {
      ...c,
      price: pick[1],
      priceUsd: pick[1],
      currency: "USD",
      referenceSource: pick[0],
      state: c.state === "empty" ? "empty" : "priced",
    };
  });
  const agg = recomputeAggregates(cells, grid.baseDeparture, grid.baseNights);
  return {
    ...grid,
    cells: agg.cells,
    cheapest: agg.cheapest,
    bestValue: agg.bestValue,
    currency: agg.currency,
    priceBasis: agg.priceBasis,
    cheapestSellable: agg.cheapestSellable,
  };
}

/**
 * Precio VENDIBLE verificado de una celda en USD, o null. Es lo que entra al pool
 * del research y a una cotización: nunca la referencia.
 */
export function sellableUsdOf(c: Pick<DiscoveryCell, "sellableUsd" | "priceUsd" | "priceKind" | "price">): number | null {
  if (typeof c.sellableUsd === "number") return c.sellableUsd;
  if (c.priceKind === "sellable" && c.price !== null && typeof c.priceUsd === "number") return c.priceUsd;
  return null;
}

/**
 * Valor USD COMPARABLE de una celda (base del sistema). Usa `priceUsd` si vino de
 * arriba; si no, asume que un precio en USD (o sin moneda) ya está en USD; una
 * moneda extranjera SIN `priceUsd` no es comparable → null (queda fuera del ranking).
 */
function usdValueOf(c: { price: number | null; priceUsd?: number | null; currency: string | null }): number | null {
  if (typeof c.priceUsd === "number") return c.priceUsd;
  if (c.price === null) return null;
  const cur = (c.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? c.price : null;
}

/** Índice de día (entero) de una fecha YYYY-MM-DD, para medir distancias. */
function dayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * Ventana de fechas de salida [base-flex .. base+flex] (YYYY-MM-DD, en orden).
 * Descarta fechas anteriores a hoy (no se ofrece salir en el pasado).
 */
export function buildDepartureWindow(base: string, flex: number): string[] {
  const notBefore = todayInAgencyTz();
  const out: string[] = [];
  for (let i = -flex; i <= flex; i++) {
    const d = shiftDate(base, i);
    if (d < notBefore) continue;
    out.push(d);
  }
  return out;
}

/**
 * Rango de noches [baseNights-flex .. baseNights+flex], acotado a ≥1 noche, en
 * orden ascendente y sin duplicados.
 */
export function buildNightsRange(baseNights: number, flex: number): number[] {
  const min = Math.max(1, baseNights - flex);
  const max = Math.max(min, baseNights + flex);
  const out: number[] = [];
  for (let n = min; n <= max; n++) out.push(n);
  return out;
}

/**
 * Ventana de salida HACIA ADELANTE `[start .. start+days-1]` (YYYY-MM-DD, en
 * orden). A diferencia de `buildDepartureWindow` (± flex simétrico, forma
 * "vecindad"), ésta cubre un tramo largo del calendario (forma "mes", estilo
 * ITA). Descarta fechas anteriores a `notBefore` (por defecto, hoy).
 */
export function buildDepartureRange(
  start: string,
  days: number,
  notBefore?: string,
): string[] {
  const floor = notBefore ?? todayInAgencyTz();
  const n = Math.max(1, Math.floor(days));
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = shiftDate(start, i);
    if (d < floor) continue;
    out.push(d);
  }
  return out;
}

/**
 * Rango de noches EXPLÍCITO `[min .. max]` (como el "7-10" de ITA), acotado a ≥1,
 * ascendente. A diferencia de `buildNightsRange` (± flex alrededor de una base
 * derivada de la vuelta), acá el usuario elige el rango directo.
 */
export function buildNightsRangeExplicit(min: number, max: number): number[] {
  const lo = Math.max(1, Math.min(min, max));
  const hi = Math.max(lo, Math.max(min, max));
  const out: number[] = [];
  for (let n = lo; n <= hi; n++) out.push(n);
  return out;
}

/**
 * Ensambla la grilla salida×duración a partir de los ejes y un mapa de precios por
 * combinación. Deriva la vuelta (salida+noches), marca la más barata y la moneda.
 */
export function assembleDiscoveryGrid(
  baseDeparture: string,
  baseNights: number,
  departureDates: string[],
  nightsOptions: number[],
  rows: DiscoveryPriceRow[],
): DiscoveryGrid {
  const priceByKey = new Map<string, DiscoveryPriceRow>();
  for (const r of rows) priceByKey.set(`${r.departureDate}|${r.nights}`, r);

  const cells: DiscoveryCell[] = [];
  for (const departureDate of departureDates) {
    for (const nights of nightsOptions) {
      const returnDate = shiftDate(departureDate, nights);
      const hit = priceByKey.get(`${departureDate}|${nights}`);
      const price = hit && hit.price > 0 ? hit.price : null;
      cells.push({
        departureDate,
        nights,
        returnDate,
        price,
        currency: hit?.currency ?? null,
        // Sin dato del nativo = "no calculada" (distinto de "sin vuelos"). Fase 3.
        state: price !== null ? "priced" : "uncomputed",
        // Propaga la señal de vuelo si la fuente la trajo (Fase 2).
        stops: hit?.stops,
        durationMinutes: hit?.durationMinutes,
        overnight: hit?.overnight,
        selfTransfer: hit?.selfTransfer,
        source: hit?.source,
        priceUsd: price !== null ? hit?.priceUsd ?? null : null,
        confidence: hit?.confidence,
        ...cellPriceFields(price, hit),
      });
    }
  }

  const agg = recomputeAggregates(cells, baseDeparture, baseNights);
  return {
    departureDates,
    nightsOptions,
    cells: agg.cells,
    cheapest: agg.cheapest,
    bestValue: agg.bestValue,
    currency: agg.currency,
    priceBasis: agg.priceBasis,
    cheapestSellable: agg.cheapestSellable,
    baseDeparture,
    baseNights,
  };
}

/** Campos de base/vendible de una celda a partir de su fila. */
function cellPriceFields(
  price: number | null,
  hit: DiscoveryPriceRow | undefined,
): Pick<DiscoveryCell, "priceKind" | "sellableUsd" | "priceSellable" | "sellableCurrency" | "verifiedAt"> {
  if (price === null || !hit) return {};
  const kind = hit.priceKind ?? (hit.confidence === "confirmed" ? "sellable" : "reference");
  if (hit.sellable) {
    // Referencia + vendible de la misma búsqueda.
    return {
      priceKind: kind,
      priceSellable: hit.sellable.price,
      sellableUsd: hit.sellable.priceUsd,
      sellableCurrency: hit.sellable.currency,
      verifiedAt: hit.sellable.at,
    };
  }
  // Fila de una fuente vendible (fan-out) → el propio `price` es vendible.
  return kind === "sellable" ? { priceKind: kind, sellableUsd: hit.priceUsd ?? null } : { priceKind: kind };
}

/**
 * (Re)calcula mismatches de moneda, `cheapest` y `bestValue` a partir de las
 * celdas. NORMALIZA A USD (base del sistema): compara sobre el valor USD de cada
 * celda (`usdValueOf`). Una celda con precio pero SIN valor USD (moneda extranjera
 * sin tasa) se marca `currencyMismatch` y NO entra al mínimo. La moneda de la
 * grilla es siempre USD. Puro (Fase F0).
 */
function recomputeAggregates(
  cells: DiscoveryCell[],
  _baseDeparture: string,
  _baseNights: number,
): {
  cells: DiscoveryCell[];
  cheapest: DiscoveryGrid["cheapest"];
  bestValue: DiscoveryGrid["bestValue"];
  currency: string | null;
  priceBasis: NonNullable<DiscoveryGrid["priceBasis"]>;
  cheapestSellable: DiscoveryGrid["cheapestSellable"];
} {
  const marked = cells.map((c) => ({
    ...c,
    currencyMismatch: c.price !== null && usdValueOf(c) === null,
  }));

  // Comparables = con precio y con valor USD (en la base del sistema).
  const comparable = marked.filter((c) => c.price !== null && !c.currencyMismatch);

  let cheapest: DiscoveryGrid["cheapest"] = null;
  let cheapestUsd = Infinity;
  for (const c of comparable) {
    const usd = usdValueOf(c) as number;
    if (usd < cheapestUsd) {
      cheapestUsd = usd;
      cheapest = {
        departureDate: c.departureDate,
        nights: c.nights,
        returnDate: c.returnDate,
        price: c.price as number,
        currency: c.currency,
        priceUsd: usd,
      };
    }
  }

  const bestValue = computeBestValue(comparable);

  // Base única: "sellable" solo si TODA celda con precio salió de una fuente vendible.
  const priced = marked.filter((c) => c.price !== null);
  const priceBasis = priced.length > 0 && priced.every((c) => c.priceKind === "sellable") ? "sellable" : "reference";

  // Mejor vendible verificado: dato aparte, nunca compite con la referencia.
  let cheapestSellable: DiscoveryGrid["cheapestSellable"] = null;
  for (const c of marked) {
    const usd = sellableUsdOf(c);
    if (usd !== null && (cheapestSellable === null || usd < cheapestSellable.priceUsd)) {
      cheapestSellable = { departureDate: c.departureDate, nights: c.nights, returnDate: c.returnDate, priceUsd: usd };
    }
  }

  return { cells: marked, cheapest, bestValue, currency: "USD", priceBasis, cheapestSellable };
}

/**
 * Mejor relación precio/vuelo de la grilla (menor `scoreCell`). Devuelve null si
 * ninguna celda trae señal de vuelo (grilla solo-precio: el "mejor" ya es el más
 * barato y no hay nada que desempatar).
 */
function computeBestValue(cells: DiscoveryCell[]): DiscoveryGrid["bestValue"] {
  const priced = cells.filter((c) => c.price !== null);
  const hasQuality = priced.some((c) => c.stops !== undefined);
  if (!hasQuality) return null;

  const durations = priced
    .map((c) => c.durationMinutes)
    .filter((x): x is number => typeof x === "number");
  const minDuration = durations.length ? Math.min(...durations) : null;

  let best: DiscoveryGrid["bestValue"] = null;
  for (const c of priced) {
    // Score en USD (base del sistema); cae al precio original si no hay valor USD.
    const usd = usdValueOf(c) ?? (c.price as number);
    const score = scoreCell(
      usd,
      { stops: c.stops, durationMinutes: c.durationMinutes, overnight: c.overnight, selfTransfer: c.selfTransfer },
      DEFAULT_SCORE_WEIGHTS,
      minDuration,
    );
    if (best === null || score < best.score) {
      best = { departureDate: c.departureDate, nights: c.nights, returnDate: c.returnDate, price: c.price as number, score };
    }
  }
  return best;
}

// --- Capa 2: verificación TOP-K vendible (Fase 3) --------------------------

/** Resultado de verificar una celda con una fuente reservable (Ignav/LiteAPI). */
export interface VerifiedCell {
  departureDate: string;
  nights: number;
  /** Precio VENDIBLE (con markup), o null si se buscó y no hay vuelos. */
  priceSellable: number | null;
  /** Precio vendible normalizado a USD (base del sistema). */
  priceUsdSellable?: number | null;
  currency: string | null;
  stops?: number;
  durationMinutes?: number | null;
  overnight?: boolean;
  selfTransfer?: boolean;
  /** Fuente reservable que verificó la celda (ej. "ignav"). */
  source: string;
  /** Cuándo se verificó (ISO). */
  verifiedAt?: string;
}

/**
 * Las K celdas con precio más baratas (por precio de REFERENCIA, en la moneda de
 * la grilla), como pares (salida, noches). Determinista ante empates. Son las
 * candidatas a verificar con una fuente reservable (no se barre el mes entero).
 */
export function topKDepartureNights(
  grid: DiscoveryGrid,
  k: number,
): Array<{ departureDate: string; nights: number }> {
  return grid.cells
    .filter((c) => c.price !== null && !c.currencyMismatch)
    .sort(
      (a, b) =>
        (usdValueOf(a) as number) - (usdValueOf(b) as number) ||
        a.departureDate.localeCompare(b.departureDate) ||
        a.nights - b.nights,
    )
    .slice(0, Math.max(0, k))
    .map((c) => ({ departureDate: c.departureDate, nights: c.nights }));
}

/**
 * Superpone las verificaciones vendibles sobre la grilla de referencia (Fase 3):
 * a las celdas verificadas les agrega `priceSellable`, la señal de vuelo y la
 * fuente; marca estado "priced" (o "empty" si se buscó y no hay vuelos). El precio
 * de REFERENCIA (`price`) se conserva para la "forma del mes". Recalcula agregados
 * (cheapest/bestValue ahora pueden usar la calidad recién verificada). Puro.
 */
export function applyVerification(grid: DiscoveryGrid, verified: VerifiedCell[]): DiscoveryGrid {
  const byKey = new Map(verified.map((v) => [`${v.departureDate}|${v.nights}`, v]));
  const cells: DiscoveryCell[] = grid.cells.map((c) => {
    const v = byKey.get(`${c.departureDate}|${c.nights}`);
    if (!v) return c;
    if (v.priceSellable === null) {
      // Se buscó y NO hay vuelos vendibles: estado "empty" (conserva referencia si había).
      return { ...c, state: "empty", source: v.source };
    }
    // Verificado con fuente reservable → la celda SUMA su precio vendible. El de
    // referencia (`price`/`priceUsd`) NO se pisa: sigue siendo la base con la que
    // se compara toda la grilla (si no, las fechas verificadas se veían más caras
    // que sus vecinas estimadas solo por llevar margen).
    return {
      ...c,
      state: "priced",
      confidence: "confirmed",
      priceSellable: v.priceSellable,
      sellableUsd: v.priceUsdSellable ?? null,
      sellableCurrency: v.currency ?? c.currency,
      verifiedAt: v.verifiedAt,
      // Celda sin referencia previa (la fuente no la traía): el vendible es su único precio.
      ...(c.price === null
        ? { price: v.priceSellable, priceUsd: v.priceUsdSellable ?? null, currency: v.currency, priceKind: "sellable" as const }
        : {}),
      stops: v.stops,
      durationMinutes: v.durationMinutes,
      overnight: v.overnight,
      selfTransfer: v.selfTransfer,
      source: v.source,
    };
  });

  const agg = recomputeAggregates(cells, grid.baseDeparture, grid.baseNights);
  return {
    ...grid,
    cells: agg.cells,
    cheapest: agg.cheapest,
    bestValue: agg.bestValue,
    currency: agg.currency,
    priceBasis: agg.priceBasis,
    cheapestSellable: agg.cheapestSellable,
  };
}

/**
 * Marca celdas de OPORTUNIDAD (Fase 1): precio USD comparable anormalmente bajo vs.
 * la ventana de la propia grilla (`scoring/opportunity`). Puro. Distinto de
 * `cheapest`/`bestValue`: no es el mínimo, es una anomalía buena. Solo considera
 * celdas con USD comparable (misma base que el ranking).
 */
export function markGridOpportunities(grid: DiscoveryGrid): DiscoveryGrid {
  const values = grid.cells.map((c) =>
    c.currencyMismatch ? null : usdValueOf(c),
  );
  const signals = opportunitySignals(values);
  const cells = grid.cells.map((c, i) => ({ ...c, opportunity: signals[i].opportunity }));
  return { ...grid, cells };
}

/**
 * Combinaciones (salida, noches) ordenadas por cercanía a la base
 * (|Δsalida| + |Δnoches|), capeadas a `cap`. Determinista ante empates para que
 * el cache sea estable. Si hay que recortar, se conservan las más relevantes.
 */
export function centeredDurationPairs(
  departureDates: string[],
  nightsOptions: number[],
  baseDeparture: string,
  baseNights: number,
  cap: number,
): Array<{ departureDate: string; nights: number }> {
  const bd = dayIndex(baseDeparture);
  const pairs: Array<{ departureDate: string; nights: number; dist: number }> = [];
  for (const departureDate of departureDates) {
    for (const nights of nightsOptions) {
      const dist = Math.abs(dayIndex(departureDate) - bd) + Math.abs(nights - baseNights);
      pairs.push({ departureDate, nights, dist });
    }
  }
  pairs.sort(
    (a, b) =>
      a.dist - b.dist ||
      a.departureDate.localeCompare(b.departureDate) ||
      a.nights - b.nights,
  );
  return pairs.slice(0, cap).map(({ departureDate, nights }) => ({ departureDate, nights }));
}

/** Noches (duración) de un par de fechas YYYY-MM-DD. */
function nightsBetween(departureDate: string, returnDate: string): number {
  return dayIndex(returnDate) - dayIndex(departureDate);
}

/** Cantidad de noches base de unos params (vuelta − ida), o 1 si es one-way. */
export function baseNightsOf(params: FlightSearchParams): number {
  return params.returnDate
    ? Math.max(1, nightsBetween(params.departureDate, params.returnDate))
    : 1;
}

/**
 * Reproyecta una matriz NATIVA ida×vuelta (LiteAPI/gflights) a filas de duración:
 * cada celda (ida, vuelta) → (salida=ida, noches=vuelta−ida). Es el corazón del
 * "movimiento 2": una matriz salida×vuelta ES una grilla salida×duración con otra
 * etiqueta. Descarta celdas sin precio o con noches < 1.
 */
export function matrixToDurationRows(matrix: FlightMatrixResult): DiscoveryPriceRow[] {
  const rows: DiscoveryPriceRow[] = [];
  for (const c of matrix.cells) {
    if (c.price === null) continue;
    const nights = nightsBetween(c.outboundDate, c.returnDate);
    if (nights < 1) continue;
    rows.push({
      departureDate: c.outboundDate,
      nights,
      price: c.price,
      currency: c.currency,
    });
  }
  return rows;
}

/** Tope de combinaciones a buscar en el fan-out (cada una es un request). */
export const DEFAULT_DISCOVERY_CAP = 40;

/**
 * Rellena la grilla salida×duración buscando cada combinación (salida, noches)
 * en paralelo con UNO O VARIOS searchers reservables (Ignav, LiteAPI). Para cada
 * combinación toma el MÁS BARATO entre todos los searchers (calidad: mejor precio
 * real por celda). Tolera searchers/combinaciones que fallan. Capeado y priorizado
 * por cercanía a la base.
 */
export async function fillDiscoveryGrid(
  searchers: FlightSearcher[],
  params: FlightSearchParams,
  depFlex: number,
  nightsFlex: number,
  cap = DEFAULT_DISCOVERY_CAP,
  ctx?: SearchContext,
): Promise<DiscoveryGrid> {
  const baseDeparture = params.departureDate;
  const baseNights = baseNightsOf(params);
  const departureDates = buildDepartureWindow(baseDeparture, depFlex);
  const nightsOptions = buildNightsRange(baseNights, nightsFlex);
  return fillDiscoveryGridAxes(
    searchers,
    params,
    departureDates,
    nightsOptions,
    baseDeparture,
    baseNights,
    cap,
    undefined,
    ctx,
  );
}

/**
 * Igual que `fillDiscoveryGrid` pero con los EJES ya calculados (fechas de salida
 * y opciones de noches). Lo usa la forma "mes × noches" (fallback reservable
 * cuando el sweep nativo no trae precios), y `fillDiscoveryGrid` para la vecindad.
 * Sigue capeando y priorizando por cercanía a la base.
 */
export async function fillDiscoveryGridAxes(
  searchers: FlightSearcher[],
  params: FlightSearchParams,
  departureDates: string[],
  nightsOptions: number[],
  baseDeparture: string,
  baseNights: number,
  cap = DEFAULT_DISCOVERY_CAP,
  deadlineMs?: number,
  ctx?: SearchContext,
  /**
   * Base de la grilla: "sellable" (default: el precio con margen) o "net" (el neto
   * del proveedor como REFERENCIA de exploración; cada celda lleva además su
   * vendible, de la misma búsqueda).
   */
  basis: "sellable" | "net" = "sellable",
): Promise<DiscoveryGrid> {
  throwIfAborted(ctx?.signal);
  const pairs = centeredDurationPairs(departureDates, nightsOptions, baseDeparture, baseNights, cap);
  // Con `deadlineMs`, la grilla se arma con lo que llegó a tiempo: una búsqueda
  // lenta ya no anula a las demás (Ignav real en paralelo tarda 11-21 s).
  const deadline =
    deadlineMs === undefined
      ? undefined
      : new Promise<never[]>((resolve) => {
          const t = setTimeout(() => resolve([]), deadlineMs);
          (t as { unref?: () => void }).unref?.();
        });

  // Una tanda de búsquedas por (combinación × searcher). Se fusiona por celda.
  const jobs = pairs.flatMap((p, i) =>
    searchers.map((s) => ({
      i,
      promise: s.search(
        {
          ...params,
          departureDate: p.departureDate,
          returnDate: shiftDate(p.departureDate, p.nights),
        },
        ctx,
      ),
    })),
  );
  const settled = await Promise.allSettled(
    jobs.map((j) => (deadline ? Promise.race([j.promise, deadline]) : j.promise)),
  );
  // Cancelado: una grilla a medio llenar no se arma ni se cachea.
  throwIfAborted(ctx?.signal);

  // Mejor precio por índice de par (entre todos los searchers), con su señal de
  // vuelo (escalas/duración/overnight/autoconexión) tomada del itinerario elegido.
  const best = new Map<number, DiscoveryPriceRow>();
  settled.forEach((outcome, k) => {
    if (outcome.status !== "fulfilled" || outcome.value.length === 0) return;
    const cheapest = outcome.value.reduce((min, r) => (r.price < min.price ? r : min));
    const i = jobs[k].i;
    const prev = best.get(i);
    if (!prev || cheapest.price < prev.price) {
      const q = flightQualityOf(cheapest);
      const net = cheapest.priceBreakdown?.net;
      const useNet = basis === "net" && typeof net === "number" && net > 0 && cheapest.price > 0;
      best.set(i, {
        departureDate: pairs[i].departureDate,
        nights: pairs[i].nights,
        // Fan-out reservable → precio vendible confirmado. Con base neta, `price` es
        // el neto (referencia) y el vendible viaja aparte, de la misma búsqueda.
        ...(useNet
          ? {
              price: net,
              priceUsd: cheapest.priceUsd != null ? (cheapest.priceUsd * net) / cheapest.price : null,
              priceKind: "reference" as const,
              sellable: {
                price: cheapest.price,
                priceUsd: cheapest.priceUsd ?? null,
                currency: cheapest.currency,
                at: new Date().toISOString(),
              },
            }
          : { price: cheapest.price, priceUsd: cheapest.priceUsd ?? null }),
        currency: cheapest.currency,
        confidence: "confirmed",
        stops: q.stops,
        durationMinutes: q.durationMinutes,
        overnight: q.overnight,
        selfTransfer: q.selfTransfer,
        source: cheapest.provider,
      });
    }
  });

  const rows: DiscoveryPriceRow[] = Array.from(best.values());

  return assembleDiscoveryGrid(baseDeparture, baseNights, departureDates, nightsOptions, rows);
}
