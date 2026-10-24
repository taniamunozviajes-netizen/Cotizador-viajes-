/**
 * QuoteSearchState — el estado ESTRUCTURADO del copiloto (Fase 2, T2.1 de la
 * auditoría del copiloto). Es lo que el agente lee y escribe a través de las tools:
 *
 *  - `intent`: los supuestos que se asumieron (y se declaran) y los requisitos del
 *    cliente, separando RESTRICCIÓN (filtra) de PREFERENCIA (ordena). La ruta, las
 *    fechas y los pasajeros NO se duplican acá: viven en `QuoteSessionV2.intent`
 *    (única fuente de verdad) y llegan a las tools por el contexto.
 *  - `searches[]`: cada búsqueda con sus parámetros, fuentes, fecha y costo, y su
 *    DATASET (itinerarios normalizados con id estable) sobre el que `query_flights`
 *    filtra, agrupa y resume sin volver a gastar en proveedores (§13.1).
 *  - `focus`: lo que la UI tiene abierto; `decisions[]`; `budgetSpentUsd`.
 *
 * PURO: reducer + saneo de lo persistido (como `sanitizeThread`). Se guarda junto al
 * hilo de la cotización v2 (campo `copilot`).
 */

import type { FlightResult } from "@/lib/flights/types";
import { normalizeItinerary, type Layover, type NormalizedItinerary } from "@/lib/flights/itinerary";
import { MAX_ACTIVITY, type ActivityStep, type GuardAudit, type StepAudit, type TurnActivity } from "./activity";

// ---------------------------------------------------------------- intent

/** Algo que el agente asumió para poder avanzar; se declara siempre al usuario. */
export interface Assumption {
  id: string;
  text: string;
  /** Campo del pedido al que afecta ("dateWindow", "passengers"…), si aplica. */
  field?: string;
  /** true cuando el vendedor lo confirmó (deja de ser un supuesto). */
  confirmed: boolean;
}

/**
 * Restricción = filtro duro (lo que no cumple, no se ofrece).
 * Preferencia = criterio para ordenar (lo que no cumple igual se puede mostrar).
 */
export type Strength = "constraint" | "preference";

export type RequirementCriterion =
  | { kind: "maxPriceUsd"; value: number; per: "person" | "total" }
  | { kind: "maxStops"; value: number }
  | { kind: "maxLayoverMinutes"; value: number }
  | { kind: "departureTime"; from: string; to: string }
  | { kind: "departureWeekdays"; days: number[] }
  | { kind: "airlines"; include?: string[]; exclude?: string[] }
  | { kind: "checkedBag" };

export interface Requirement {
  id: string;
  strength: Strength;
  criterion: RequirementCriterion;
  /** Cómo lo dijo el vendedor ("que no salga de madrugada"). */
  text?: string;
}

export interface CopilotIntent {
  assumptions: Assumption[];
  requirements: Requirement[];
}

// ---------------------------------------------------------------- dataset

/** Fuente de un precio: referencia (ITA/Google, no se vende) o reservable (Ignav). */
export type PriceSource = "reference" | "bookable";

/** Fila del dataset de una búsqueda: el itinerario normalizado + de dónde salió. */
export interface FlightRow extends NormalizedItinerary {
  searchId: string;
  source: PriceSource;
  confidence: "estimated" | "confirmed" | null;
  /** Día de la semana de la salida (0 = domingo), precalculado para filtrar rápido. */
  weekday: number;
  selfTransfer: boolean;
}

/** Celda de una grilla salida × noches (precio mínimo estimado por celda). */
export interface GridCell {
  departureDate: string;
  returnDate: string;
  nights: number;
  priceUsd: number | null;
  source: PriceSource;
}

export type SearchTool =
  | "search_flights"
  | "explore_dates"
  | "price_calendar"
  | "confirm_bookable"
  | "run_research"
  | "verify_price"
  | "compare_markets";

export interface SearchRecord {
  id: string;
  tool: SearchTool;
  /** Parámetros con que se llamó (los validados por la tool). */
  params: Record<string, unknown>;
  /** Proveedores que aportaron datos. */
  sources: string[];
  /** ISO. */
  at: string;
  costUsd: number;
  status: "ok" | "error";
  error?: string;
  /** Dataset normalizado (consultable con `query_flights`). */
  rows: FlightRow[];
  /** Grilla mes × noches (explore_dates). */
  grid?: GridCell[];
  /** Resumen chico de lo que devolvió la ruta (campeones, contexto…). */
  summary?: Record<string, unknown>;
  /**
   * Ofertas crudas para las tools que las necesitan (verificar, comparar mercados o
   * estructuras). Solo las más relevantes (ver `MAX_OFFERS_PER_SEARCH`): el resto se
   * puede volver a buscar.
   */
  offers: Record<string, FlightResult>;
  /** true si el dataset se recortó por los topes. */
  truncated: boolean;
}

// ---------------------------------------------------------------- foco y decisiones

export interface Focus {
  /** Qué panel tiene abierto la UI. */
  panel?: "destinations" | "dates" | "flights" | "hotels" | "quote";
  searchId?: string;
  /** Itinerarios que el vendedor está mirando (ids estables). */
  itineraryIds?: string[];
  /** Opción de la cotización activa. */
  optionId?: string;
}

export interface Decision {
  id: string;
  at: string;
  by: "user" | "agent";
  text: string;
  itineraryIds?: string[];
}

/**
 * Algo que la vendedora VIO en un turno (citado en el texto, en una tarjeta o en el
 * borrador), con el precio con que se mostró. Viaja en el estado serializado: así el
 * modelo puede volver a citar "la de US$ 4.200" de un turno anterior y la guarda la
 * acepta si la cita con su id (ajuste 1 de la eval). Si una re-verificación cambió el
 * precio, acá queda el NUEVO.
 */
export interface ShownItem {
  id: string;
  /** "EZE → MAD · 15/03 · directo · IB". */
  label: string;
  totalUsd: number | null;
  perPersonUsd: number | null;
  pax: number;
  source: PriceSource;
  searchId: string;
  /** ISO: cuándo se mostró. */
  at: string;
  /** El precio se re-verificó: "confirmed" igual, "changed" distinto (ya es el nuevo). */
  verified?: "confirmed" | "changed";
}

export interface QuoteSearchState {
  intent: CopilotIntent;
  searches: SearchRecord[];
  focus: Focus;
  decisions: Decision[];
  budgetSpentUsd: number;
  /** Lo último mostrado, lo más reciente primero (tope `MAX_SHOWN`). */
  shown?: ShownItem[];
  /**
   * Lo que hizo el copiloto en cada pedido (pestaña Actividad IA), el más viejo primero.
   * Vive en el cliente: no viaja al server en cada turno (el server no lo lee).
   */
  activity?: TurnActivity[];
}

export const EMPTY_SEARCH_STATE: QuoteSearchState = {
  intent: { assumptions: [], requirements: [] },
  searches: [],
  focus: {},
  decisions: [],
  budgetSpentUsd: 0,
};

/** Topes de lo que se guarda (la cotización se persiste entera en disco). */
export const MAX_SEARCHES = 20;
export const MAX_ROWS_PER_SEARCH = 2000;
export const MAX_OFFERS_PER_SEARCH = 150;
export const MAX_DECISIONS = 100;
export const MAX_ASSUMPTIONS = 30;
export const MAX_REQUIREMENTS = 30;
export const MAX_SHOWN = 12;

// ---------------------------------------------------------------- construcción

function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y, (m || 1) - 1, d || 1);
  return Number.isNaN(t) ? -1 : new Date(t).getUTCDay();
}

/** Fuente de un resultado: lo reservable se vende; lo demás es referencia. */
export function sourceOf(r: FlightResult): PriceSource {
  if (r.provenance?.kind) return r.provenance.kind === "sellable" && r.bookable ? "bookable" : "reference";
  return r.bookable ? "bookable" : "reference";
}

/** Fila del dataset a partir de un resultado de vuelo. */
export function rowFromResult(r: FlightResult, searchId: string): FlightRow {
  const n = normalizeItinerary(r);
  return {
    ...n,
    searchId,
    source: sourceOf(r),
    confidence: r.provenance?.confidence ?? r.confidence ?? null,
    weekday: weekdayOf(n.departureDate),
    selfTransfer: r.requiresSelfTransfer === true,
  };
}

/**
 * Ids cuyas ofertas crudas se guardan: las más baratas, las de escala más corta y
 * las más rápidas (lo que más probablemente se verifique o compare).
 */
function offerIdsToKeep(rows: FlightRow[], max: number): Set<string> {
  const per = Math.ceil(max / 3);
  const keep = new Set<string>();
  const by = (key: (r: FlightRow) => number | null) =>
    rows
      .filter((r) => key(r) !== null)
      .sort((a, b) => (key(a) as number) - (key(b) as number))
      .slice(0, per);
  for (const r of by((x) => x.priceUsd)) keep.add(r.id);
  for (const r of by((x) => x.longestLayoverMinutes)) keep.add(r.id);
  for (const r of by((x) => x.durationMinutes)) keep.add(r.id);
  return keep;
}

export interface NewSearch {
  id: string;
  tool: SearchTool;
  params: Record<string, unknown>;
  at: string;
  costUsd: number;
  results?: FlightResult[];
  grid?: GridCell[];
  summary?: Record<string, unknown>;
  status?: "ok" | "error";
  error?: string;
}

/**
 * Arma el registro de una búsqueda: normaliza el dataset (un id = una fila, gana el
 * precio más bajo), aplica los topes y guarda las ofertas crudas más relevantes.
 */
export function buildSearchRecord(s: NewSearch): SearchRecord {
  const byId = new Map<string, { row: FlightRow; offer: FlightResult }>();
  for (const r of s.results ?? []) {
    if (!r?.outbound?.segments?.length) continue;
    const row = rowFromResult(r, s.id);
    const prev = byId.get(row.id);
    if (!prev || (row.priceUsd ?? Infinity) < (prev.row.priceUsd ?? Infinity)) byId.set(row.id, { row, offer: r });
  }
  let entries = [...byId.values()].sort((a, b) => (a.row.priceUsd ?? Infinity) - (b.row.priceUsd ?? Infinity));
  const truncated = entries.length > MAX_ROWS_PER_SEARCH;
  if (truncated) entries = entries.slice(0, MAX_ROWS_PER_SEARCH);
  const rows = entries.map((e) => e.row);
  const keep = offerIdsToKeep(rows, MAX_OFFERS_PER_SEARCH);
  const offers: Record<string, FlightResult> = {};
  for (const e of entries) if (keep.has(e.row.id)) offers[e.row.id] = e.offer;
  return {
    id: s.id,
    tool: s.tool,
    params: s.params,
    sources: [...new Set(rows.map((r) => r.provider))],
    at: s.at,
    costUsd: s.costUsd,
    status: s.status ?? "ok",
    error: s.error,
    rows,
    grid: s.grid,
    summary: s.summary,
    offers,
    truncated,
  };
}

// ---------------------------------------------------------------- reducer

export type SearchStateAction =
  | { type: "ADD_SEARCH"; search: SearchRecord }
  | { type: "SET_FOCUS"; focus: Focus }
  | { type: "ADD_DECISION"; decision: Decision }
  | { type: "UPSERT_ASSUMPTION"; assumption: Assumption }
  | { type: "REMOVE_ASSUMPTION"; id: string }
  | { type: "UPSERT_REQUIREMENT"; requirement: Requirement }
  | { type: "REMOVE_REQUIREMENT"; id: string }
  | { type: "ADD_SPEND"; usd: number }
  /** Una iniciativa del copiloto ya mostrada para esa búsqueda (se avisa una sola vez). */
  | { type: "MARK_INITIATIVE"; searchId: string; key: string }
  /** Lo que se mostró en un turno (va primero; reemplaza lo anterior con el mismo id). */
  | { type: "RECORD_SHOWN"; items: ShownItem[] }
  /** El estado que devuelve un turno del agente (Fase 3: el orquestador corre en el server). */
  | { type: "REPLACE"; state: QuoteSearchState }
  /** El registro de un pedido (en vivo: se reemplaza por id a medida que avanza). */
  | { type: "UPSERT_ACTIVITY"; activity: TurnActivity }
  | { type: "CLEAR" };

const capTail = <T>(list: T[], max: number) => (list.length > max ? list.slice(list.length - max) : list);

function upsert<T extends { id: string }>(list: T[], item: T, max: number): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return capTail([...list, item], max);
  const next = [...list];
  next[i] = item;
  return next;
}

export function searchStateReducer(s: QuoteSearchState, a: SearchStateAction): QuoteSearchState {
  switch (a.type) {
    case "ADD_SEARCH":
      // El costo de la búsqueda se suma al gasto del pedido.
      return {
        ...s,
        searches: capTail([...s.searches.filter((x) => x.id !== a.search.id), a.search], MAX_SEARCHES),
        budgetSpentUsd: round4(s.budgetSpentUsd + Math.max(0, a.search.costUsd)),
      };
    case "SET_FOCUS":
      return { ...s, focus: { ...a.focus } };
    case "ADD_DECISION":
      return { ...s, decisions: capTail([...s.decisions, a.decision], MAX_DECISIONS) };
    case "UPSERT_ASSUMPTION":
      return { ...s, intent: { ...s.intent, assumptions: upsert(s.intent.assumptions, a.assumption, MAX_ASSUMPTIONS) } };
    case "REMOVE_ASSUMPTION":
      return { ...s, intent: { ...s.intent, assumptions: s.intent.assumptions.filter((x) => x.id !== a.id) } };
    case "UPSERT_REQUIREMENT":
      return { ...s, intent: { ...s.intent, requirements: upsert(s.intent.requirements, a.requirement, MAX_REQUIREMENTS) } };
    case "REMOVE_REQUIREMENT":
      return { ...s, intent: { ...s.intent, requirements: s.intent.requirements.filter((r) => r.id !== a.id) } };
    case "ADD_SPEND":
      return { ...s, budgetSpentUsd: round4(s.budgetSpentUsd + Math.max(0, a.usd)) };
    case "MARK_INITIATIVE":
      return {
        ...s,
        searches: s.searches.map((x) =>
          x.id === a.searchId && !initiativesOf(x).includes(a.key)
            ? { ...x, summary: { ...(x.summary ?? {}), initiatives: [...initiativesOf(x), a.key] } }
            : x,
        ),
      };
    case "RECORD_SHOWN": {
      const ids = new Set(a.items.map((x) => x.id));
      return { ...s, shown: [...a.items, ...(s.shown ?? []).filter((x) => !ids.has(x.id))].slice(0, MAX_SHOWN) };
    }
    case "REPLACE": {
      // El server no conoce la actividad (no viaja): se conserva la del cliente.
      const next = sanitizeSearchState(a.state);
      return next ? { ...next, ...(next.activity ?? s.activity ? { activity: next.activity ?? s.activity } : {}) } : s;
    }
    case "UPSERT_ACTIVITY":
      return { ...s, activity: upsert(s.activity ?? [], a.activity, MAX_ACTIVITY) };
    case "CLEAR":
      return EMPTY_SEARCH_STATE;
    default:
      return s;
  }
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

// ---------------------------------------------------------------- lectura

/** Iniciativas ya mostradas para una búsqueda ("savings"…). */
export function initiativesOf(search: SearchRecord): string[] {
  const v = search.summary?.initiatives;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function findSearch(s: QuoteSearchState, id: string): SearchRecord | undefined {
  return s.searches.find((x) => x.id === id);
}

/**
 * Filas de las búsquedas pedidas (todas si no se piden), sin repetir id: el mismo
 * producto visto en dos búsquedas cuenta una vez, con el dato de la más reciente.
 */
export function rowsOf(s: QuoteSearchState, searchIds?: string[]): FlightRow[] {
  const wanted = searchIds?.length ? new Set(searchIds) : null;
  const byId = new Map<string, FlightRow>();
  for (const search of s.searches) {
    if (wanted && !wanted.has(search.id)) continue;
    for (const r of search.rows) byId.set(r.id, r);
  }
  return [...byId.values()];
}

/** La fila más reciente con ese id estable. */
export function findRow(s: QuoteSearchState, id: string): FlightRow | undefined {
  for (let i = s.searches.length - 1; i >= 0; i--) {
    const r = s.searches[i].rows.find((x) => x.id === id);
    if (r) return r;
  }
  return undefined;
}

/** La oferta cruda más reciente con ese id (estable o el del proveedor). */
export function findOffer(s: QuoteSearchState, id: string): FlightResult | undefined {
  for (let i = s.searches.length - 1; i >= 0; i--) {
    const offers = s.searches[i].offers;
    if (offers[id]) return offers[id];
    const byOfferId = Object.values(offers).find((o) => o.id === id);
    if (byOfferId) return byOfferId;
  }
  return undefined;
}

// ---------------------------------------------------------------- saneo

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function criterionFrom(v: unknown): RequirementCriterion | null {
  if (!isObj(v)) return null;
  switch (v.kind) {
    case "maxPriceUsd": {
      const value = num(v.value);
      return value === null ? null : { kind: "maxPriceUsd", value, per: v.per === "person" ? "person" : "total" };
    }
    case "maxStops":
    case "maxLayoverMinutes": {
      const value = num(v.value);
      return value === null ? null : { kind: v.kind, value };
    }
    case "departureTime": {
      const from = str(v.from);
      const to = str(v.to);
      return from && to ? { kind: "departureTime", from, to } : null;
    }
    case "departureWeekdays": {
      const days = Array.isArray(v.days) ? v.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6) : [];
      return days.length ? { kind: "departureWeekdays", days } : null;
    }
    case "airlines": {
      const include = strList(v.include);
      const exclude = strList(v.exclude);
      return include.length || exclude.length
        ? { kind: "airlines", ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}) }
        : null;
    }
    case "checkedBag":
      return { kind: "checkedBag" };
    default:
      return null;
  }
}

function layoverFrom(v: unknown): Layover | null {
  if (!isObj(v)) return null;
  return {
    airport: str(v.airport) ?? "",
    minutes: num(v.minutes),
    leg: v.leg === "inbound" ? "inbound" : "outbound",
  };
}

function rowFrom(v: unknown, searchId: string): FlightRow | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const departureDate = str(v.departureDate);
  if (!id || !departureDate) return null;
  const layovers = Array.isArray(v.layovers) ? v.layovers.map(layoverFrom).filter((l): l is Layover => l !== null) : [];
  return {
    id,
    offerId: str(v.offerId) ?? id,
    itineraryHash: str(v.itineraryHash) ?? "",
    provider: str(v.provider) ?? "",
    bookable: v.bookable === true,
    departureDate,
    returnDate: str(v.returnDate) ?? null,
    origin: str(v.origin) ?? "",
    destination: str(v.destination) ?? "",
    priceUsd: num(v.priceUsd),
    stops: num(v.stops) ?? layovers.length,
    durationMinutes: num(v.durationMinutes),
    layovers,
    longestLayoverMinutes: num(v.longestLayoverMinutes),
    departureTime: str(v.departureTime) ?? "",
    arrivalTime: str(v.arrivalTime) ?? "",
    carriers: strList(v.carriers),
    checkedBags: num(v.checkedBags),
    searchId,
    // Sin dato de fuente, lo prudente es tratarlo como referencia (no se vende).
    source: v.source === "bookable" ? "bookable" : "reference",
    confidence: v.confidence === "confirmed" || v.confidence === "estimated" ? v.confidence : null,
    weekday: weekdayOf(departureDate),
    selfTransfer: v.selfTransfer === true,
  };
}

const SEARCH_TOOLS: SearchTool[] = ["search_flights", "explore_dates", "price_calendar", "confirm_bookable", "run_research", "verify_price", "compare_markets"];

function searchFrom(v: unknown): SearchRecord | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const at = str(v.at);
  const tool = SEARCH_TOOLS.find((t) => t === v.tool);
  if (!id || !at || !tool) return null;
  const rawRows = Array.isArray(v.rows) ? v.rows.slice(0, MAX_ROWS_PER_SEARCH) : [];
  const rows = rawRows.map((r) => rowFrom(r, id)).filter((r): r is FlightRow => r !== null);
  const offers: Record<string, FlightResult> = {};
  if (isObj(v.offers)) {
    for (const [k, o] of Object.entries(v.offers).slice(0, MAX_OFFERS_PER_SEARCH)) {
      if (isObj(o) && typeof o.id === "string" && isObj(o.outbound)) offers[k] = o as unknown as FlightResult;
    }
  }
  const grid = Array.isArray(v.grid)
    ? v.grid
        .filter(isObj)
        .map((c) => ({
          departureDate: str(c.departureDate) ?? "",
          returnDate: str(c.returnDate) ?? "",
          nights: num(c.nights) ?? 0,
          priceUsd: num(c.priceUsd),
          source: (c.source === "bookable" ? "bookable" : "reference") as PriceSource,
        }))
        .filter((c) => c.departureDate)
    : undefined;
  return {
    id,
    tool,
    params: isObj(v.params) ? v.params : {},
    sources: strList(v.sources),
    at,
    costUsd: Math.max(0, num(v.costUsd) ?? 0),
    status: v.status === "error" ? "error" : "ok",
    error: str(v.error),
    rows,
    grid,
    summary: isObj(v.summary) ? v.summary : undefined,
    offers,
    truncated: v.truncated === true || (Array.isArray(v.rows) && v.rows.length > MAX_ROWS_PER_SEARCH),
  };
}

/** Lee un estado persistido sin confiar en él (datos viejos o rotos → lo válido o undefined). */
export function sanitizeSearchState(raw: unknown): QuoteSearchState | undefined {
  if (!isObj(raw)) return undefined;
  const intent = isObj(raw.intent) ? raw.intent : {};
  const assumptions: Assumption[] = (Array.isArray(intent.assumptions) ? intent.assumptions : [])
    .filter(isObj)
    .filter((a) => typeof a.id === "string" && typeof a.text === "string")
    .map((a) => ({ id: a.id as string, text: a.text as string, field: str(a.field), confirmed: a.confirmed === true }));
  const requirements: Requirement[] = [];
  for (const r of Array.isArray(intent.requirements) ? intent.requirements : []) {
    if (!isObj(r) || typeof r.id !== "string") continue;
    const criterion = criterionFrom(r.criterion);
    if (!criterion) continue;
    requirements.push({ id: r.id, strength: r.strength === "preference" ? "preference" : "constraint", criterion, text: str(r.text) });
  }
  const searches = (Array.isArray(raw.searches) ? raw.searches : [])
    .map(searchFrom)
    .filter((x): x is SearchRecord => x !== null);
  const focusRaw = isObj(raw.focus) ? raw.focus : {};
  const panels = ["destinations", "dates", "flights", "hotels", "quote"] as const;
  const focus: Focus = {
    panel: panels.find((p) => p === focusRaw.panel),
    searchId: str(focusRaw.searchId),
    itineraryIds: Array.isArray(focusRaw.itineraryIds) ? strList(focusRaw.itineraryIds) : undefined,
    optionId: str(focusRaw.optionId),
  };
  const decisions: Decision[] = (Array.isArray(raw.decisions) ? raw.decisions : [])
    .filter(isObj)
    .filter((d) => typeof d.id === "string" && typeof d.at === "string" && typeof d.text === "string")
    .map((d) => ({
      id: d.id as string,
      at: d.at as string,
      by: d.by === "agent" ? "agent" : "user",
      text: d.text as string,
      itineraryIds: Array.isArray(d.itineraryIds) ? strList(d.itineraryIds) : undefined,
    }));
  const shown: ShownItem[] = (Array.isArray(raw.shown) ? raw.shown : [])
    .filter(isObj)
    .filter((x) => typeof x.id === "string")
    .slice(0, MAX_SHOWN)
    .map((x) => ({
      id: x.id as string,
      label: str(x.label) ?? "",
      totalUsd: num(x.totalUsd),
      perPersonUsd: num(x.perPersonUsd),
      pax: Math.max(1, num(x.pax) ?? 1),
      source: x.source === "bookable" ? "bookable" : "reference",
      searchId: str(x.searchId) ?? "",
      at: str(x.at) ?? "",
      ...(x.verified === "confirmed" || x.verified === "changed" ? { verified: x.verified } : {}),
    }));
  const activity = (Array.isArray(raw.activity) ? raw.activity : []).map(activityFrom).filter((x): x is TurnActivity => x !== null);
  return {
    intent: { assumptions: capTail(assumptions, MAX_ASSUMPTIONS), requirements: capTail(requirements, MAX_REQUIREMENTS) },
    searches: capTail(searches, MAX_SEARCHES),
    focus,
    decisions: capTail(decisions, MAX_DECISIONS),
    budgetSpentUsd: Math.max(0, num(raw.budgetSpentUsd) ?? 0),
    ...(shown.length ? { shown } : {}),
    ...(activity.length ? { activity: capTail(activity, MAX_ACTIVITY) } : {}),
  };
}

const STEP_STATUS: ActivityStep["status"][] = ["running", "ok", "error", "timeout", "blocked"];
const TURN_STATUS: TurnActivity["status"][] = ["running", "done", "blocked", "error", "stopped"];

/** Un registro de actividad persistido: lo válido, con los textos acotados. */
function stepAuditFrom(v: unknown): StepAudit | undefined {
  if (!isObj(v)) return undefined;
  const total = num(v.total);
  const matched = num(v.matched);
  const payingPax = num(v.payingPax);
  return {
    args: isObj(v.args) ? v.args : {},
    searchIds: strList(v.searchIds).slice(0, MAX_SEARCHES),
    seenIds: strList(v.seenIds).slice(0, 60),
    ...(total !== null ? { total } : {}),
    ...(isObj(v.filter) ? { filter: v.filter } : {}),
    ...(typeof v.sort === "string" ? { sort: v.sort } : {}),
    ...(matched !== null ? { matched } : {}),
    ...(payingPax !== null ? { payingPax } : {}),
  };
}

const GUARD_STATUS: GuardAudit["status"][] = ["ok", "retry", "fallback", "n/a"];

function guardAuditFrom(v: unknown): GuardAudit | undefined {
  if (!isObj(v)) return undefined;
  return {
    status: GUARD_STATUS.find((st) => st === v.status) ?? "n/a",
    rejected: (Array.isArray(v.rejected) ? v.rejected : []).map(num).filter((n): n is number => n !== null).slice(0, 30),
    mentions: (Array.isArray(v.mentions) ? v.mentions : []).filter(isObj).slice(0, 30).flatMap((m) => {
      const amountUsd = num(m.amountUsd);
      return typeof m.raw === "string" && amountUsd !== null ? [{ raw: m.raw, amountUsd, ids: strList(m.ids).slice(0, 4) }] : [];
    }),
  };
}

function activityFrom(v: unknown): TurnActivity | null {
  if (!isObj(v) || typeof v.id !== "string" || typeof v.at !== "string") return null;
  const und = isObj(v.understood) ? v.understood : {};
  const steps: ActivityStep[] = (Array.isArray(v.steps) ? v.steps : []).filter(isObj).slice(0, 40).map((x) => ({
    id: str(x.id) ?? "",
    tool: str(x.tool) ?? "",
    label: str(x.label) ?? "",
    params: strList(x.params).slice(0, 12),
    // Un paso que quedó "en curso" al cerrar la página ya no corre.
    status: STEP_STATUS.find((st) => st === x.status && st !== "running") ?? (x.status === "running" ? "error" : "ok"),
    at: str(x.at) ?? "",
    ms: num(x.ms),
    estimateUsd: num(x.estimateUsd) ?? 0,
    costUsd: num(x.costUsd) ?? 0,
    ...(typeof x.summary === "string" ? { summary: x.summary.slice(0, 600) } : {}),
    ...(isObj(x.bySource) ? { bySource: x.bySource as ActivityStep["bySource"] } : {}),
    ...(Array.isArray(x.ids) ? { ids: strList(x.ids).slice(0, 12) } : {}),
    ...(Array.isArray(x.notes) ? { notes: strList(x.notes).slice(0, 8) } : {}),
    ...(typeof x.error === "string" ? { error: x.error.slice(0, 300) } : {}),
    ...(isObj(x.late) && typeof x.late.summary === "string" ? { late: { at: str(x.late.at) ?? "", summary: x.late.summary } } : {}),
    ...(isObj(x.audit) ? { audit: stepAuditFrom(x.audit) } : {}),
  }));
  return {
    id: v.id,
    at: v.at,
    request: (str(v.request) ?? "").slice(0, 2000),
    status: TURN_STATUS.find((st) => st === v.status && st !== "running") ?? (v.status === "running" ? "stopped" : "done"),
    understood: { trip: strList(und.trip), assumptions: strList(und.assumptions), requirements: strList(und.requirements) },
    steps,
    ...(isObj(v.recommendation) ? { recommendation: v.recommendation as TurnActivity["recommendation"] } : {}),
    ...(isObj(v.answer) ? { answer: v.answer as TurnActivity["answer"] } : {}),
    ...(isObj(v.timing) ? { timing: v.timing as TurnActivity["timing"] } : {}),
    ...(isObj(v.cost) ? { cost: v.cost as TurnActivity["cost"] } : {}),
    ...(typeof v.model === "string" ? { model: v.model } : {}),
    ...(isObj(v.guardAudit) ? { guardAudit: guardAuditFrom(v.guardAudit) } : {}),
  };
}
