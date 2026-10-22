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
  if (dates.length > 1) return `${dates.length} fechas: ${dm(dates[0])}–${dm(dates[dates.length - 1])}`;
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
