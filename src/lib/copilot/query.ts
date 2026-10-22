/**
 * Motor de `query_flights` (Fase 2, §13.1): consultas DETERMINISTAS sobre el dataset
 * de una o varias búsquedas — filtrar, ordenar, agrupar y resumir — para que la IA
 * maneje masas de datos (todos los vuelos de un mes) sin leer el crudo ni volver a
 * gastar en proveedores.
 *
 * PURO. Devuelve un resumen compacto + el top-N con ids, con un tope de tamaño para
 * no inflar el contexto del LLM.
 *
 * Regla de la usuaria: los precios de REFERENCIA (ITA/Google) y los RESERVABLES no se
 * mezclan sin rotular. Por eso las estadísticas salen siempre separadas por fuente y
 * cada fila del top lleva su `source`.
 */

import { score } from "@/lib/scoring/engine";
import { FASTEST_WEIGHTS, SCHEDULE_WEIGHTS, VALUE_WEIGHTS, resolveWeights } from "@/lib/scoring/weights";
import type { ScoreCandidate, Weights } from "@/lib/scoring/types";
import type { FlightRow, PriceSource, Requirement } from "./state";

export interface TimeRange {
  /** HH:mm inclusive. Si `from` > `to`, el rango cruza la medianoche (22:00–06:00). */
  from: string;
  to: string;
}

export interface FlightFilter {
  minPriceUsd?: number;
  maxPriceUsd?: number;
  /** Cómo leer el precio máximo: por pasajero que paga o total del grupo (default total). */
  pricePer?: "person" | "total";
  minStops?: number;
  maxStops?: number;
  /** Escala más larga ≤ N minutos (los que no informan la duración quedan fuera). */
  maxLayoverMinutes?: number;
  /** Escala más corta ≥ N minutos (conexión cómoda). */
  minLayoverMinutes?: number;
  maxDurationMinutes?: number;
  departureTime?: TimeRange;
  arrivalTime?: TimeRange;
  /** Días de salida permitidos (0 = domingo). */
  weekdays?: number[];
  dateFrom?: string;
  dateTo?: string;
  /** Alguna de estas aerolíneas opera el itinerario. */
  airlines?: string[];
  excludeAirlines?: string[];
  origins?: string[];
  destinations?: string[];
  /** Conecta en alguno de estos aeropuertos. */
  via?: string[];
  excludeVia?: string[];
  source?: PriceSource;
  providers?: string[];
  /** Solo con valija despachada incluida. */
  checkedBag?: boolean;
  excludeSelfTransfer?: boolean;
}

export const SORT_FIELDS = [
  "priceUsd",
  "durationMinutes",
  "stops",
  "longestLayoverMinutes",
  "departureDate",
  "departureTime",
  "arrivalTime",
] as const;
export type SortField = (typeof SORT_FIELDS)[number];

/** Perfiles del motor de scoring (los rankings nombrados). */
export const SORT_PROFILES = ["cheapest", "shortestLayover", "fastest", "bestValue", "bestSchedule", "bestOverall"] as const;
export type SortProfile = (typeof SORT_PROFILES)[number];

export const GROUP_KEYS = [
  "departureDate",
  "returnDate",
  "weekday",
  "carrier",
  "origin",
  "destination",
  "via",
  "stops",
  "provider",
  "source",
] as const;
export type GroupKey = (typeof GROUP_KEYS)[number];

export interface FlightQuery {
  filter?: FlightFilter;
  sort?: { by: SortField | SortProfile; dir?: "asc" | "desc"; weights?: Partial<Weights> };
  groupBy?: GroupKey;
  /** Tamaño del top (default 10, máx. 25). */
  limit?: number;
  /** Con `groupBy`: cuántas filas del top por grupo (default 1). */
  topPerGroup?: number;
  /** Pasajeros que pagan (para `pricePer: "person"`). Default 1. */
  payingPax?: number;
}

export interface PriceStats {
  count: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
}

/** Estadísticas por fuente: nunca se promedia referencia con reservable. */
export interface StatsBySource {
  bookable: PriceStats | null;
  reference: PriceStats | null;
}

export interface GroupSummary {
  key: string;
  count: number;
  prices: StatsBySource;
  /** Id de la fila más barata del grupo (de cualquier fuente; ver `source` en el top). */
  cheapestId: string | null;
}

/** Fila compacta del top (lo que la IA lee y cita por id). */
export interface CompactRow {
  id: string;
  source: PriceSource;
  provider: string;
  priceUsd: number | null;
  departureDate: string;
  returnDate: string | null;
  departureTime: string;
  arrivalTime: string;
  route: string;
  stops: number;
  via: string[];
  longestLayoverMinutes: number | null;
  durationMinutes: number | null;
  carriers: string[];
  checkedBags: number | null;
  group?: string;
}

export interface QueryResult {
  /** Filas en el dataset consultado. */
  total: number;
  /** Filas que pasaron el filtro. */
  matched: number;
  /** De las que pasaron, cuántas no tienen precio en USD (no entran en las estadísticas). */
  withoutPrice: number;
  prices: StatsBySource;
  groups?: GroupSummary[];
  /** Cantidad total de grupos (aunque `groups` se haya recortado). */
  groupCount?: number;
  top: CompactRow[];
  sortedBy: string;
  /** true si se recortó algo para respetar el tope de tamaño. */
  truncated: boolean;
}

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 25;
export const MAX_GROUPS = 40;
/** Tope de tamaño de la respuesta serializada (caracteres ≈ contexto del LLM). */
export const MAX_RESULT_CHARS = 12000;

// ---------------------------------------------------------------- filtro

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return Number.isFinite(h) ? h * 60 + (Number.isFinite(m) ? m : 0) : NaN;
};

function inRange(hhmm: string, r: TimeRange): boolean {
  const t = toMin(hhmm);
  if (Number.isNaN(t)) return false;
  const a = toMin(r.from);
  const b = toMin(r.to);
  return a <= b ? t >= a && t <= b : t >= a || t <= b;
}

const upperSet = (list?: string[]) => (list?.length ? new Set(list.map((x) => x.toUpperCase())) : null);
const viaOf = (r: FlightRow) => r.layovers.map((l) => l.airport).filter(Boolean);

function shortestLayover(r: FlightRow): number | null {
  if (r.layovers.length === 0) return null;
  if (r.layovers.some((l) => l.minutes === null)) return null;
  return Math.min(...r.layovers.map((l) => l.minutes as number));
}

/** Compila el filtro una vez (sets en mayúscula) y devuelve el predicado. */
export function compileFilter(f: FlightFilter = {}, payingPax = 1): (r: FlightRow) => boolean {
  const airlines = upperSet(f.airlines);
  const exAirlines = upperSet(f.excludeAirlines);
  const origins = upperSet(f.origins);
  const destinations = upperSet(f.destinations);
  const via = upperSet(f.via);
  const exVia = upperSet(f.excludeVia);
  const providers = f.providers?.length ? new Set(f.providers.map((p) => p.toLowerCase())) : null;
  const weekdays = f.weekdays?.length ? new Set(f.weekdays) : null;
  const factor = f.pricePer === "person" ? Math.max(1, payingPax) : 1;
  const maxPrice = f.maxPriceUsd !== undefined ? f.maxPriceUsd * factor : undefined;
  const minPrice = f.minPriceUsd !== undefined ? f.minPriceUsd * factor : undefined;

  return (r) => {
    if (maxPrice !== undefined && (r.priceUsd === null || r.priceUsd > maxPrice)) return false;
    if (minPrice !== undefined && (r.priceUsd === null || r.priceUsd < minPrice)) return false;
    if (f.maxStops !== undefined && r.stops > f.maxStops) return false;
    if (f.minStops !== undefined && r.stops < f.minStops) return false;
    if (f.maxLayoverMinutes !== undefined && (r.longestLayoverMinutes === null || r.longestLayoverMinutes > f.maxLayoverMinutes)) return false;
    if (f.minLayoverMinutes !== undefined) {
      const s = shortestLayover(r);
      if (s !== null && s < f.minLayoverMinutes) return false;
      if (s === null && r.layovers.length > 0) return false;
    }
    if (f.maxDurationMinutes !== undefined && (r.durationMinutes === null || r.durationMinutes > f.maxDurationMinutes)) return false;
    if (f.departureTime && !inRange(r.departureTime, f.departureTime)) return false;
    if (f.arrivalTime && !inRange(r.arrivalTime, f.arrivalTime)) return false;
    if (weekdays && !weekdays.has(r.weekday)) return false;
    if (f.dateFrom && r.departureDate < f.dateFrom) return false;
    if (f.dateTo && r.departureDate > f.dateTo) return false;
    if (airlines && !r.carriers.some((c) => airlines.has(c.toUpperCase()))) return false;
    if (exAirlines && r.carriers.some((c) => exAirlines.has(c.toUpperCase()))) return false;
    if (origins && !origins.has(r.origin.toUpperCase())) return false;
    if (destinations && !destinations.has(r.destination.toUpperCase())) return false;
    if (via && !viaOf(r).some((a) => via.has(a.toUpperCase()))) return false;
    if (exVia && viaOf(r).some((a) => exVia.has(a.toUpperCase()))) return false;
    if (f.source && r.source !== f.source) return false;
    if (providers && !providers.has(r.provider.toLowerCase())) return false;
    if (f.checkedBag && !(r.checkedBags !== null && r.checkedBags > 0)) return false;
    if (f.excludeSelfTransfer && r.selfTransfer) return false;
    return true;
  };
}

// ---------------------------------------------------------------- orden

const nullsLast = (a: number | string | null, b: number | string | null, dir: 1 | -1) => {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -dir : a > b ? dir : 0;
};

/** Desempate estable: precio y luego id (mismo dataset → mismo orden). */
const tie = (a: FlightRow, b: FlightRow) => nullsLast(a.priceUsd, b.priceUsd, 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function candidateOf(r: FlightRow): ScoreCandidate | null {
  if (r.priceUsd === null) return null;
  return {
    id: r.id,
    priceUsd: r.priceUsd,
    durationMinutes: r.durationMinutes,
    stops: r.stops,
    overnight: r.arrivalTime !== "" && r.departureTime !== "" && toMin(r.arrivalTime) < toMin(r.departureTime),
    selfTransfer: r.selfTransfer,
    longestLayoverHours: r.longestLayoverMinutes === null ? null : r.longestLayoverMinutes / 60,
    confidence: r.confidence ?? undefined,
    hasCheckedBag: r.checkedBags !== null && r.checkedBags > 0,
  };
}

/** Ordena por un perfil del motor de scoring (los que no tienen precio van al final). */
function sortByProfile(rows: FlightRow[], profile: SortProfile, weights?: Partial<Weights>): FlightRow[] {
  switch (profile) {
    case "cheapest":
      return [...rows].sort(tie);
    case "shortestLayover":
      // Igual que el ranking nombrado del motor: escala más larga ascendente, a igual
      // espera el más barato; sin dato de escalas, al final.
      return [...rows].sort((a, b) => nullsLast(a.longestLayoverMinutes, b.longestLayoverMinutes, 1) || tie(a, b));
    default: {
      const w =
        profile === "fastest" ? FASTEST_WEIGHTS
        : profile === "bestValue" ? VALUE_WEIGHTS
        : profile === "bestSchedule" ? SCHEDULE_WEIGHTS
        : resolveWeights(weights);
      const byId = new Map(rows.map((r) => [r.id, r]));
      const candidates = rows.map(candidateOf).filter((c): c is ScoreCandidate => c !== null);
      const ranked = score(candidates, { weights: w }).ranked.map((s) => byId.get(s.candidate.id) as FlightRow);
      const unpriced = rows.filter((r) => r.priceUsd === null).sort(tie);
      return [...ranked, ...unpriced];
    }
  }
}

export function sortRows(rows: FlightRow[], sort: FlightQuery["sort"]): FlightRow[] {
  const by = sort?.by ?? "cheapest";
  if ((SORT_PROFILES as readonly string[]).includes(by)) return sortByProfile(rows, by as SortProfile, sort?.weights);
  const field = by as SortField;
  const dir = sort?.dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => nullsLast(a[field] === "" ? null : a[field], b[field] === "" ? null : b[field], dir) || tie(a, b));
}

// ---------------------------------------------------------------- resumen

/** Percentil por interpolación lineal sobre una lista YA ordenada. */
function pct(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function priceStats(prices: number[]): PriceStats | null {
  if (prices.length === 0) return null;
  const s = [...prices].sort((a, b) => a - b);
  return {
    count: s.length,
    min: r2(s[0]),
    p25: r2(pct(s, 0.25)),
    median: r2(pct(s, 0.5)),
    p75: r2(pct(s, 0.75)),
    max: r2(s[s.length - 1]),
  };
}

function statsBySource(rows: FlightRow[]): StatsBySource {
  const b: number[] = [];
  const ref: number[] = [];
  for (const r of rows) {
    if (r.priceUsd === null) continue;
    (r.source === "bookable" ? b : ref).push(r.priceUsd);
  }
  return { bookable: priceStats(b), reference: priceStats(ref) };
}

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** Claves de grupo de una fila (un itinerario con dos aerolíneas está en ambos grupos). */
function groupKeysOf(r: FlightRow, key: GroupKey): string[] {
  switch (key) {
    case "departureDate":
      return [r.departureDate];
    case "returnDate":
      return [r.returnDate ?? "solo ida"];
    case "weekday":
      return [WEEKDAYS[r.weekday] ?? "?"];
    case "carrier":
      return r.carriers.length ? r.carriers : ["?"];
    case "origin":
      return [r.origin];
    case "destination":
      return [r.destination];
    case "via": {
      const v = [...new Set(viaOf(r))];
      return v.length ? v : ["directo"];
    }
    case "stops":
      return [String(r.stops)];
    case "provider":
      return [r.provider];
    case "source":
      return [r.source];
  }
}

export function compactRow(r: FlightRow, group?: string): CompactRow {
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
    via: viaOf(r),
    longestLayoverMinutes: r.longestLayoverMinutes,
    durationMinutes: r.durationMinutes,
    carriers: r.carriers,
    checkedBags: r.checkedBags,
    ...(group !== undefined ? { group } : {}),
  };
}

const cheapestOf = (rows: FlightRow[]) =>
  rows.reduce<FlightRow | null>((best, r) => (r.priceUsd !== null && (best === null || tie(r, best) < 0) ? r : best), null);

/**
 * Corre la consulta. Con `groupBy`, el top trae las mejores `topPerGroup` filas de
 * cada grupo (en el orden pedido), y los grupos se ordenan por su clave (las fechas
 * quedan en orden cronológico).
 */
export function queryFlights(rows: FlightRow[], q: FlightQuery = {}): QueryResult {
  const limit = Math.min(MAX_LIMIT, Math.max(1, q.limit ?? DEFAULT_LIMIT));
  const pass = compileFilter(q.filter, q.payingPax ?? 1);
  const matched = rows.filter(pass);
  const sorted = sortRows(matched, q.sort);
  const sortedBy = `${q.sort?.by ?? "cheapest"}${q.sort?.dir === "desc" ? " desc" : ""}`;

  const result: QueryResult = {
    total: rows.length,
    matched: matched.length,
    withoutPrice: matched.filter((r) => r.priceUsd === null).length,
    prices: statsBySource(matched),
    top: [],
    sortedBy,
    truncated: false,
  };

  if (!q.groupBy) {
    result.top = sorted.slice(0, limit).map((r) => compactRow(r));
    result.truncated = sorted.length > limit;
    return fitSize(result);
  }

  const groups = new Map<string, FlightRow[]>();
  for (const r of sorted) {
    for (const k of groupKeysOf(r, q.groupBy)) {
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
    }
  }
  const keys = [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  result.groupCount = keys.length;
  const shown = keys.slice(0, MAX_GROUPS);
  result.groups = shown.map((k) => {
    const g = groups.get(k) as FlightRow[];
    return { key: k, count: g.length, prices: statsBySource(g), cheapestId: cheapestOf(g)?.id ?? null };
  });
  const perGroup = Math.max(1, Math.min(5, q.topPerGroup ?? 1));
  const top: CompactRow[] = [];
  for (const k of shown) {
    for (const r of (groups.get(k) as FlightRow[]).slice(0, perGroup)) top.push(compactRow(r, k));
  }
  // Con grupos el tope del top se estira hasta cubrir un grupo por día del mes.
  const groupLimit = Math.max(limit, Math.min(top.length, MAX_GROUPS));
  result.top = top.slice(0, groupLimit);
  result.truncated = keys.length > shown.length || top.length > groupLimit;
  return fitSize(result);
}

/** Recorta el top y después los grupos hasta que la respuesta entre en el tope de tamaño. */
function fitSize(r: QueryResult, maxChars = MAX_RESULT_CHARS): QueryResult {
  let out = r;
  while (JSON.stringify(out).length > maxChars) {
    if (out.top.length > 3) out = { ...out, top: out.top.slice(0, Math.ceil(out.top.length * 0.7)), truncated: true };
    else if (out.groups && out.groups.length > 5) out = { ...out, groups: out.groups.slice(0, Math.ceil(out.groups.length * 0.7)), truncated: true };
    else break;
  }
  return out;
}

/**
 * Filtro que imponen las RESTRICCIONES del pedido (las preferencias no filtran:
 * ordenan). Lo explícito de cada consulta pisa a esto.
 */
export function filterFromRequirements(reqs: Requirement[]): FlightFilter {
  const f: FlightFilter = {};
  for (const r of reqs) {
    if (r.strength !== "constraint") continue;
    const c = r.criterion;
    switch (c.kind) {
      case "maxPriceUsd":
        f.maxPriceUsd = c.value;
        f.pricePer = c.per;
        break;
      case "maxStops":
        f.maxStops = c.value;
        break;
      case "maxLayoverMinutes":
        f.maxLayoverMinutes = c.value;
        break;
      case "departureTime":
        f.departureTime = { from: c.from, to: c.to };
        break;
      case "departureWeekdays":
        f.weekdays = c.days;
        break;
      case "airlines":
        if (c.include) f.airlines = c.include;
        if (c.exclude) f.excludeAirlines = c.exclude;
        break;
      case "checkedBag":
        f.checkedBag = true;
        break;
    }
  }
  return f;
}
