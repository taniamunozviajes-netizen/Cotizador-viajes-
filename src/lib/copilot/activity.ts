/**
 * La ACTIVIDAD del copiloto en palabras: qué buscó (con qué parámetros), qué fuente dio
 * cada precio y cuándo. PURO: lo usan el detalle "de dónde salió" de cada resultado, el
 * desplegable "qué hice" del chat y la pestaña Actividad IA.
 */

const SOURCE_LABEL: Record<string, string> = {
  ignav: "Ignav",
  liteapi: "LiteAPI",
  itamx: "ITA Matrix",
  gflights: "Google Flights",
  searchapi: "Google Flights (SearchApi, pago)",
  "apify-gflights": "Google Flights (Apify)",
  travelpayouts: "Travelpayouts",
  kiwi: "Kiwi MCP",
};

/** Nombre de una fuente para mostrar ("itamx" → "ITA Matrix"). */
export function sourceLabel(id: string): string {
  return SOURCE_LABEL[id] ?? id;
}

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const codes = (v: unknown): string =>
  (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((x) => typeof x === "string").join("/") || "?";

/** "1 adulto", "2 adultos + 1 menor". */
export function paxText(p: Record<string, unknown>): string {
  const n = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : 0);
  const adults = Math.max(1, n("adults"));
  const kids = n("children") + n("infantsInSeat") + n("infantsOnLap");
  return `${adults} ${adults === 1 ? "adulto" : "adultos"}${kids ? ` + ${kids} ${kids === 1 ? "menor" : "menores"}` : ""}`;
}

/** Fechas de una búsqueda en palabras ("12/03 → 26/03", "30 fechas: 01/01–30/01"). */
function datesText(p: Record<string, unknown>): string {
  const dates = Array.isArray(p.departureDates) ? (p.departureDates as string[]).filter((x) => typeof x === "string") : [];
  if (dates.length > 1) {
    const nights = typeof p.nights === "number" ? ` · ida y vuelta de ${p.nights} noches` : "";
    return `${dates.length} fechas: ${dm(dates[0])}–${dm(dates[dates.length - 1])}${nights}`;
  }
  const dep = typeof p.departureDate === "string" ? p.departureDate : typeof p.startDate === "string" ? p.startDate : "";
  if (typeof p.windowDays === "number" && typeof p.startDate === "string") return `salidas ${dm(p.startDate)} + ${p.windowDays} días`;
  if (typeof p.days === "number" && dep) return `${p.days} días desde ${dm(dep)}`;
  const ret = typeof p.returnDate === "string" ? p.returnDate : "";
  return dep ? `${dm(dep)}${ret ? ` → ${dm(ret)}` : " (solo ida)"}` : "";
}

/**
 * Los parámetros de una búsqueda en líneas legibles: ruta, fechas, noches, pasajeros,
 * fuentes. Sin datos sensibles (no hay ninguno en los parámetros de búsqueda).
 */
export function paramsLines(params: Record<string, unknown>): string[] {
  const p = params ?? {};
  const out: string[] = [];
  const from = p.origins ?? p.origin;
  const to = p.destinations ?? p.destination;
  if (from || to) out.push(`${codes(from)} → ${codes(to)}`);
  const d = datesText(p);
  if (d) out.push(d);
  if (typeof p.nightsMin === "number") out.push(p.nightsMin === p.nightsMax ? `${p.nightsMin} noches` : `${p.nightsMin}–${p.nightsMax} noches`);
  if (p.adults !== undefined) out.push(paxText(p));
  if (typeof p.cabinClass === "string" && p.cabinClass !== "economy") out.push(p.cabinClass);
  if (typeof p.maxStops === "number") out.push(p.maxStops === 0 ? "sin escalas" : `máx. ${p.maxStops} escalas`);
  if (typeof p.market === "string") out.push(`mercado ${p.market}`);
  const providers = Array.isArray(p.providers) ? (p.providers as string[]) : [];
  if (providers.length) out.push(`fuentes: ${providers.map(sourceLabel).join(", ")}`);
  return out;
}

const PRICE_TYPE: Record<string, string> = {
  search: "búsqueda",
  "calendar-estimate": "estimado de calendario",
  "matrix-cell": "celda de matriz",
  verified: "verificado",
  composed: "compuesto (varios tickets)",
};

/** Tipo de precio en palabras ("estimado de calendario"). */
export function priceTypeLabel(t: string | undefined): string {
  return (t && PRICE_TYPE[t]) ?? "búsqueda";
}

/** "22/10 14:32" en la zona de la agencia. */
export function stampLabel(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
}

// ---------------------------------------------------------------- registro de un pedido

/**
 * Lo que un paso tocó del dataset, para auditarlo después contra las filas guardadas en la
 * cotización (no se copian acá: viven en `QuoteSearchState.searches`).
 */
export interface StepAudit {
  /** Los argumentos tal cual los mandó la IA. */
  args: Record<string, unknown>;
  /** Búsquedas (datasets) sobre las que trabajó el paso. */
  searchIds: string[];
  /** Filas del dataset en ese momento. */
  total?: number;
  /** Ids que la IA recibió fila por fila; del resto vio solo las estadísticas. */
  seenIds: string[];
  /** query_flights: filtro efectivo (con las restricciones del pedido), orden y cuántas cumplieron. */
  filter?: Record<string, unknown>;
  sort?: string;
  matched?: number;
  /** Pasajeros que pagan, para leer un tope de precio "por persona". */
  payingPax?: number;
}

/** Un monto citado en la respuesta y las filas del dataset que tienen ese precio. */
export interface PriceMention {
  raw: string;
  amountUsd: number;
  ids: string[];
}

/** Qué hizo la guarda numérica con la respuesta del pedido. */
export interface GuardAudit {
  /** ok: pasó; retry: el primer borrador se rechazó y se rehízo; fallback: se reemplazó por texto determinista; n/a: no hubo respuesta de la IA. */
  status: "ok" | "retry" | "fallback" | "n/a";
  /** Montos sin respaldo de los borradores rechazados. */
  rejected: number[];
  /** Montos de la respuesta final. */
  mentions: PriceMention[];
}

/** Un paso del pedido: una tool, con lo que pidió y lo que trajo cada fuente. */
export interface ActivityStep {
  /** Id de la tool call. */
  id: string;
  tool: string;
  /** "Calendario ITA + Google TUC → AEP · 30 días". */
  label: string;
  /** Parámetros legibles (ruta, fechas, fuentes; o filtros/orden de query_flights). */
  params: string[];
  status: "running" | "ok" | "error" | "timeout" | "blocked";
  /** ISO de inicio. */
  at: string;
  ms: number | null;
  estimateUsd: number;
  costUsd: number;
  /** Resumen de lo que trajo ("214 itinerarios · 30 fechas"). */
  summary?: string;
  /** Por fuente: cuántos resultados y el mínimo (total del grupo). */
  bySource?: Record<string, { count: number; minTotalUsd: number | null; status?: string; note?: string }>;
  /** Ids que devolvió (top de una consulta, confirmados…). */
  ids?: string[];
  /** Avisos de la tool (una fuente que falló o tardó, el respaldo pago de Google…). */
  notes?: string[];
  error?: string;
  /** Lo que llegó DESPUÉS de cortar la tool por tiempo (se completó en la pestaña). */
  late?: { at: string; summary: string };
  /** Lo que tocó del dataset (vista de auditoría). */
  audit?: StepAudit;
}

/** Lo que hizo el copiloto en UN pedido (se guarda con la cotización). */
export interface TurnActivity {
  id: string;
  /** ISO de inicio. */
  at: string;
  request: string;
  status: "running" | "done" | "blocked" | "error" | "stopped";
  /** Qué entendió: la ficha, los supuestos y las restricciones. */
  understood: { trip: string[]; assumptions: string[]; requirements: string[] };
  steps: ActivityStep[];
  /** Por qué recomendó lo que recomendó. */
  recommendation?: { picks: { label: string; id: string; source: string; provider: string; totalUsd: number | null }[]; reasons: string[] };
  answer?: { source: "ai" | "fallback"; stoppedBy: string; guard?: string; excerpt: string };
  timing?: { totalMs: number; llmMs: number; providersMs: number };
  cost?: { llmUsd: number; providerUsd: number; totalUsd: number; budgetUsd: number };
  model?: string;
  guardAudit?: GuardAudit;
}

/** Pedidos guardados por cotización (los más viejos se descartan). */
export const MAX_ACTIVITY = 20;

const usdText = (n: number | null | undefined) => (typeof n === "number" ? `US$ ${Math.round(n).toLocaleString("es-AR")}` : "s/precio");

/** La ficha del pedido en líneas. */
export function tripLines(trip: { route?: { origins?: string[]; destinations?: string[] }; dateWindow?: { start: string; windowDays: number }; nightsRange?: { min: number; max: number }; passengers?: Record<string, unknown> }): string[] {
  const out: string[] = [];
  if (trip.route?.origins?.length || trip.route?.destinations?.length) out.push(`${codes(trip.route?.origins)} → ${codes(trip.route?.destinations)}`);
  if (trip.dateWindow) out.push(trip.dateWindow.windowDays > 1 ? `salida ${dm(trip.dateWindow.start)} + ${trip.dateWindow.windowDays} días` : `salida ${dm(trip.dateWindow.start)}`);
  if (trip.nightsRange) out.push(trip.nightsRange.min === trip.nightsRange.max ? `${trip.nightsRange.min} noches` : `${trip.nightsRange.min}–${trip.nightsRange.max} noches`);
  if (trip.passengers) out.push(paxText(trip.passengers));
  return out.length ? out : ["(pedido vacío)"];
}

const SORT_LABEL: Record<string, string> = {
  cheapest: "más barato",
  priceUsd: "más barato",
  shortestLayover: "escala más corta",
  longestLayoverMinutes: "escala más corta",
  fastest: "más rápido",
  durationMinutes: "más rápido",
  bestValue: "mejor precio/calidad",
  bestSchedule: "mejores horarios",
  bestOverall: "mejor en general",
};

/** Filtros, orden y agrupación de una consulta query_flights, en palabras. */
export function queryLines(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  const f = (args.filter ?? {}) as Record<string, unknown>;
  const parts = Object.entries(f).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join("/") : typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  if (parts.length) out.push(`filtro ${parts.join(", ")}`);
  const sort = (args.sort ?? {}) as { by?: string; dir?: string };
  if (sort.by) out.push(`orden: ${SORT_LABEL[sort.by] ?? sort.by}${sort.dir === "desc" ? " (desc.)" : ""}`);
  if (typeof args.groupBy === "string") out.push(`agrupado por ${args.groupBy}`);
  if (typeof args.limit === "number") out.push(`top ${args.limit}`);
  if (Array.isArray(args.searchIds)) out.push(`sobre ${(args.searchIds as string[]).join(", ")}`);
  if (args.applyConstraints === false) out.push("sin las restricciones del pedido");
  return out.length ? out : ["todo el dataset"];
}

/** Parámetros legibles de una tool call. */
export function stepParams(tool: string, args: unknown): string[] {
  const a = (args ?? {}) as Record<string, unknown>;
  if (tool === "query_flights") return queryLines(a);
  if (tool === "compare_options" || tool === "confirm_bookable") return Array.isArray(a.ids) ? [`ids: ${(a.ids as string[]).join(", ")}`] : [];
  if (tool === "verify_price" || tool === "compare_markets" || tool === "price_context") return typeof a.id === "string" ? [`id: ${a.id}`] : paramsLines(a);
  if (tool === "search_flights") {
    const src = Array.isArray(a.sources) ? (a.sources as string[]) : ["ita", "google"];
    const lines = paramsLines(a);
    return [...lines, `fuentes: ${src.map((x) => ({ ita: "ITA Matrix", google: "Google Flights", ignav: "Ignav" })[x] ?? x).join(", ")}`];
  }
  if (tool === "price_calendar" || tool === "explore_dates") {
    const src = Array.isArray(a.sources) ? (a.sources as string[]) : ["ita", "google"];
    return [
      ...paramsLines(a),
      ...(tool === "price_calendar" && typeof a.nights !== "number" ? ["solo ida"] : []),
      `fuentes: ${src.map((x) => ({ ita: "ITA Matrix", google: "Google Flights" })[x] ?? x).join(", ")}`,
      ...(tool === "explore_dates" ? [`verifica en Ignav: ${typeof a.verifyTop === "number" ? a.verifyTop : 5} celdas`] : []),
    ];
  }
  return paramsLines(a);
}

type Out = Record<string, unknown>;
type SrcStats = { itineraries?: number; minTotalUsd?: number | null };

/** Lo que trajo una tool, en un resumen y por fuente (sin datos crudos). */
export function stepResults(tool: string, output: unknown): Pick<ActivityStep, "summary" | "bySource" | "ids"> {
  const o = (output ?? {}) as Out;
  const tops = (v: unknown) => (Array.isArray(v) ? v.map((x) => (x as { id?: string })?.id).filter((x): x is string => typeof x === "string") : []);
  switch (tool) {
    case "search_flights": {
      const bySource: ActivityStep["bySource"] = {};
      for (const [k, v] of Object.entries((o.bySource ?? {}) as Record<string, SrcStats>)) bySource[k] = { count: v.itineraries ?? 0, minTotalUsd: v.minTotalUsd ?? null };
      return { summary: `${o.itineraries ?? 0} itinerarios · ${o.dates ?? 1} ${o.dates === 1 ? "fecha" : "fechas"}`, bySource, ids: tops(o.top).slice(0, 5) };
    }
    case "price_calendar": {
      const bySource: ActivityStep["bySource"] = {};
      for (const s of (o.sources ?? []) as { id: string; status: string; daysWithPrice?: number; cheapestTotalUsd?: number | null }[]) {
        bySource[s.id] = { count: s.daysWithPrice ?? 0, minTotalUsd: s.cheapestTotalUsd ?? null, status: s.status, note: "días con precio" };
      }
      const best = ((o.bestDates ?? []) as { date: string; totalUsd?: number }[])[0];
      return { summary: `${o.daysWithPrice ?? 0} de ${o.days ?? "?"} días con precio${best ? ` · más barato ${dm(best.date)} ${usdText(best.totalUsd)}` : ""}`, bySource };
    }
    case "explore_dates": {
      const bySource: ActivityStep["bySource"] = {};
      for (const s of (o.attempts ?? []) as { id: string; status: string; cells?: number | null }[]) bySource[s.id] = { count: s.cells ?? 0, minTotalUsd: null, status: s.status };
      return { summary: `${o.cellsWithPrice ?? 0} celdas con precio de ${o.totalCells ?? 0} · ${o.verifiedCells ?? 0} verificadas en Ignav`, bySource };
    }
    case "confirm_bookable": {
      const ms = (o.matches ?? []) as { id: string; status: string; bookableId?: string; bookableTotalUsd?: number; referenceTotalUsd?: number }[];
      return {
        summary: `${o.confirmed ?? 0} de ${ms.length} confirmadas en Ignav${ms.length ? `: ${ms.map((m) => (m.status === "confirmed" ? `${m.id} ${usdText(m.referenceTotalUsd)} ref. → ${usdText(m.bookableTotalUsd)} reservable` : `${m.id} no está`)).join(" · ")}` : ""}`,
        ids: ms.map((m) => m.bookableId ?? m.id),
      };
    }
    case "query_flights":
      return { summary: `${o.matched ?? 0} de ${o.total ?? 0} cumplen${typeof o.groupCount === "number" ? ` · ${o.groupCount} grupos` : ""}`, ids: tops(o.top).slice(0, 5) };
    case "compare_options":
      return { summary: `${tops(o.options).length} opciones comparadas`, ids: tops(o.options) };
    case "verify_price":
      return { summary: `estado: ${String(o.status ?? "?")}` };
    case "run_research":
      return { summary: `${((o.champions ?? []) as unknown[]).length} destinos con campeón (solo confirmados)` };
    default:
      return {};
  }
}

/** Una línea por paso para el desplegable del chat ("qué hice"). */
export function stepLine(s: ActivityStep): string {
  const src = Object.entries(s.bySource ?? {})
    .map(([k, v]) => `${sourceLabel(k)} ${v.status && v.status !== "ok" ? v.status : v.count || "✓"}`)
    .join(", ");
  const time = s.ms === null ? "" : ` · ${(s.ms / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} s`;
  const cost = s.costUsd > 0 ? ` · US$ ${s.costUsd.toLocaleString("es-AR", { maximumFractionDigits: 3 })}` : "";
  const state = s.status === "ok" ? "" : s.status === "running" ? " · en curso" : s.status === "blocked" ? " · frenado por el tope" : ` · ${s.status}${s.error ? `: ${s.error}` : ""}`;
  return `${s.label}${s.summary ? ` — ${s.summary}` : ""}${src ? ` (${src})` : ""}${time}${cost}${state}`;
}
