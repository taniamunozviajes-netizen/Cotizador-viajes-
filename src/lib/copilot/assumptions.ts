/**
 * El campo de la ficha al que pertenece cada supuesto. Con campo, el supuesto marca su
 * chip ("COR → MAD · supuesto") en vez de repetirlo suelto al lado. PURO.
 */

/** Los chips de la ficha (los mismos que edita `IntentEditor`). */
export const BRIEF_FIELDS = ["route", "dates", "nights", "pax"] as const;
export type BriefField = (typeof BRIEF_FIELDS)[number];

/** Lo que el agente declara que asumió, antes de que el vendedor lo confirme. */
export interface AssumptionDraft {
  field?: BriefField;
  text: string;
}

/** Nombres que usan otras partes del pedido para el mismo chip. */
const ALIASES: Record<string, BriefField> = {
  route: "route",
  origin: "route",
  origins: "route",
  destination: "route",
  destinations: "route",
  dates: "dates",
  dateWindow: "dates",
  departure: "dates",
  nights: "nights",
  nightsRange: "nights",
  pax: "pax",
  passengers: "pax",
};

export function briefField(field: string | undefined): BriefField | undefined {
  return field ? ALIASES[field] : undefined;
}

/** Palabra entera (con tildes y eñes: `\b` de JS no las toma como letras). */
const words = (list: string) => new RegExp(`(?<!\\p{L})(${list})(?!\\p{L})`, "iu");

const KEYWORDS: [BriefField, RegExp][] = [
  ["route", words("origen|destino|ruta|aeropuerto")],
  ["dates", words("salida|fecha|ventana|enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre")],
  ["nights", words("noches?|estad[ií]a|semanas?|solo ida|regreso")],
  ["pax", words("adultos?|pasajeros?|niñ[oa]s?|menores?|beb[eé]s?|infantes?")],
];

/**
 * El campo de un supuesto escrito a mano, solo si el texto habla de UNO: "1 adulto,
 * clase económica" → pax; "Noviembre, 1 semana" toca dos chips y queda suelto.
 */
export function inferBriefField(text: string): BriefField | undefined {
  const hits = KEYWORDS.filter(([, re]) => re.test(text)).map(([f]) => f);
  return hits.length === 1 ? hits[0] : undefined;
}

/** El chip de un supuesto: el campo que trae o, si no trae, el que se deduce del texto. */
export function assumptionField(a: { field?: string; text: string }): BriefField | undefined {
  return briefField(a.field) ?? inferBriefField(a.text);
}

/** Un supuesto tal como llega (texto suelto o `{ field, text }`), normalizado. */
export function assumptionDraft(v: unknown): AssumptionDraft | null {
  const raw = typeof v === "string" ? { text: v } : v && typeof v === "object" ? (v as { field?: unknown; text?: unknown }) : null;
  if (!raw || typeof raw.text !== "string" || !raw.text.trim()) return null;
  const text = raw.text.trim().slice(0, 200);
  const field = assumptionField({ field: typeof raw.field === "string" ? raw.field : undefined, text });
  return field ? { field, text } : { text };
}

export const assumptionDrafts = (v: unknown): AssumptionDraft[] =>
  (Array.isArray(v) ? v : []).map(assumptionDraft).filter((a): a is AssumptionDraft => a !== null);
