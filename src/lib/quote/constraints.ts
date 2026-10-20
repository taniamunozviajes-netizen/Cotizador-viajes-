/**
 * Restricciones del pedido como ESTADO visible (F3 del rediseño).
 *
 * Una restricción dicha en conversación ("el cliente no puede salir un domingo") no
 * puede perderse en el scroll de un chat: vive en `intent.preferences.constraints`,
 * se muestra como chip removible en la barra superior y la usan la grilla (filas
 * rayadas, no borradas) y la lista de vuelos (ocultos con aviso). PURO.
 */

import type { FlightResult } from "@/lib/flights/types";
import type { Constraints } from "@/lib/scoring/types";
import { budgetLabel } from "@/lib/scoring/budget";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { QuoteIntent } from "./session";

export const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const WEEKDAYS_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;

/** Día de la semana (0 = domingo) de una fecha YYYY-MM-DD o ISO local, sin zona. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function isExcludedDate(date: string, weekdays: number[] | undefined): boolean {
  return Boolean(date && weekdays?.length && weekdays.includes(weekdayOf(date)));
}

function daysLabel(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 2 && sorted[0] === 0 && sorted[1] === 6) return "fin de semana";
  if (sorted.length === 1) return WEEKDAYS[sorted[0]];
  return sorted.map((d) => WEEKDAYS_SHORT[d]).join(", ");
}

/**
 * Motivo por el que un vuelo no cumple las restricciones de días, o null. Solo días:
 * escalas/presupuesto ya los filtran el scoring y los filtros de la lista.
 */
export function flightExclusion(f: FlightResult, k: Constraints | undefined): string | null {
  if (!k) return null;
  const dep = f.outbound.segments[0]?.departsAt ?? "";
  if (isExcludedDate(dep, k.excludeDepartureWeekdays)) return `sale un ${WEEKDAYS[weekdayOf(dep)]}`;
  const ret = f.inbound?.segments[0]?.departsAt ?? "";
  if (isExcludedDate(ret, k.excludeReturnWeekdays)) return `vuelve un ${WEEKDAYS[weekdayOf(ret)]}`;
  return null;
}

const DAY_WORDS: Record<string, number> = {
  domingo: 0, domingos: 0,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sabado: 6, sabados: 6,
};
/** Palabras que pueden ir dentro de una lista de días ("el sábado ni el domingo"). */
const LIST_GLUE = new Set(["un", "el", "los", "las", "ni", "y", "o", "dia", "dias", "ningun"]);

export interface WeekdayPhrase {
  departure: number[];
  return: number[];
  /** Días que la frase vuelve a habilitar ("sí puede salir el domingo"). */
  allowDeparture: number[];
  allowReturn: number[];
}

/** Lee la lista de días al comienzo de `tail` ("un domingo ni sábado, porque…" → [0, 6]). */
function leadingDays(tail: string): number[] {
  const tokens = tail
    .replace(/fin(es)? de semana/g, " sabado domingo ")
    .replace(/[,/]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out: number[] = [];
  for (const tok of tokens) {
    if (tok in DAY_WORDS) out.push(DAY_WORDS[tok]);
    else if (!LIST_GLUE.has(tok)) break;
  }
  return [...new Set(out)];
}

/**
 * Restricciones de día de la semana en una frase del vendedor. Determinista,
 * español rioplatense: "no puede salir un domingo", "no vuelve ni sábado ni
 * domingo", "que no viaje el fin de semana", "sí puede salir el domingo".
 */
export function parseWeekdayPhrase(text: string): WeekdayPhrase {
  const t = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const out: WeekdayPhrase = { departure: [], return: [], allowDeparture: [], allowReturn: [] };
  const re = /\b(no|tampoco|si|tambien)\b((?:\s+\w+){0,3}?)\s+(salir|sale|salga|viajar|viaja|viaje|partir|parte|volar|vuela|volver|vuelve|vuelva|regresar|regresa|regrese)\b([^.;]*)/g;
  for (const m of t.matchAll(re)) {
    const negative = m[1] === "no" || m[1] === "tampoco";
    const isReturn = /^(volver|vuelve|vuelva|regresar|regresa|regrese)$/.test(m[3]);
    const days = leadingDays(m[4]);
    if (!days.length) continue;
    const bucket = negative ? (isReturn ? out.return : out.departure) : isReturn ? out.allowReturn : out.allowDeparture;
    bucket.push(...days.filter((d) => !bucket.includes(d)));
  }
  // "sin salidas el domingo" / "nada de salir los sábados"
  for (const m of t.matchAll(/\b(?:sin|nada de)\s+(?:salidas?|salir)\s+([^.;]*)/g)) {
    for (const d of leadingDays(m[1])) if (!out.departure.includes(d)) out.departure.push(d);
  }
  return out;
}

/** Aplica una frase de días sobre restricciones existentes (sin mutarlas). */
export function applyWeekdayPhrase(k: Constraints, p: WeekdayPhrase): Constraints {
  const merge = (current: number[] | undefined, add: number[], allow: number[]) => {
    const set = new Set(current ?? []);
    for (const d of add) set.add(d);
    for (const d of allow) set.delete(d);
    return [...set].sort((a, b) => a - b);
  };
  const next: Constraints = { ...k };
  const dep = merge(k.excludeDepartureWeekdays, p.departure, p.allowDeparture);
  const ret = merge(k.excludeReturnWeekdays, p.return, p.allowReturn);
  if (dep.length) next.excludeDepartureWeekdays = dep;
  else delete next.excludeDepartureWeekdays;
  if (ret.length) next.excludeReturnWeekdays = ret;
  else delete next.excludeReturnWeekdays;
  return next;
}

export function hasWeekdaySignal(p: WeekdayPhrase): boolean {
  return p.departure.length + p.return.length + p.allowDeparture.length + p.allowReturn.length > 0;
}

/** Texto del cambio para el hilo ("no sale domingo · vuelve a habilitar sábado"). */
export function weekdayChangeText(p: WeekdayPhrase): string[] {
  const names = (ds: number[]) => ds.map((d) => WEEKDAYS[d]).join(" ni ");
  const out: string[] = [];
  if (p.departure.length) out.push(`no sale ${names(p.departure)}`);
  if (p.return.length) out.push(`no vuelve ${names(p.return)}`);
  if (p.allowDeparture.length) out.push(`puede salir ${names(p.allowDeparture)}`);
  if (p.allowReturn.length) out.push(`puede volver ${names(p.allowReturn)}`);
  return out;
}

export interface ConstraintChip {
  id: string;
  label: string;
  /** Intent parcial que quita esta restricción (para `SET_INTENT`). */
  remove: (intent: QuoteIntent) => Partial<QuoteIntent>;
}

function without(intent: QuoteIntent, key: keyof Constraints): Partial<QuoteIntent> {
  const prefs = intent.preferences ?? { weights: { ...DEFAULT_WEIGHTS } };
  const constraints = { ...(prefs.constraints ?? {}) };
  delete constraints[key];
  return { preferences: { ...prefs, constraints } };
}

/** Chips de las restricciones activas, en orden estable. */
export function constraintChips(intent: QuoteIntent): ConstraintChip[] {
  const k = intent.preferences?.constraints;
  if (!k) return [];
  const chips: ConstraintChip[] = [];
  if (k.excludeDepartureWeekdays?.length) {
    chips.push({
      id: "excludeDepartureWeekdays",
      label: `no sale ${daysLabel(k.excludeDepartureWeekdays)}`,
      remove: (i) => without(i, "excludeDepartureWeekdays"),
    });
  }
  if (k.excludeReturnWeekdays?.length) {
    chips.push({
      id: "excludeReturnWeekdays",
      label: `no vuelve ${daysLabel(k.excludeReturnWeekdays)}`,
      remove: (i) => without(i, "excludeReturnWeekdays"),
    });
  }
  if (typeof k.budgetUsdMax === "number") {
    chips.push({
      id: "budgetUsdMax",
      label: budgetLabel(k) ?? "",
      remove: (i) => without(i, "budgetUsdMax"),
    });
  }
  if (typeof k.maxStops === "number") {
    chips.push({
      id: "maxStops",
      label: k.maxStops === 0 ? "solo directos" : `máx. ${k.maxStops} escala${k.maxStops === 1 ? "" : "s"}`,
      remove: (i) => without(i, "maxStops"),
    });
  }
  if (typeof k.maxLayoverHours === "number") {
    chips.push({
      id: "maxLayoverHours",
      label: `escalas ≤ ${k.maxLayoverHours} h`,
      remove: (i) => without(i, "maxLayoverHours"),
    });
  }
  if (k.noOvernight) chips.push({ id: "noOvernight", label: "sin nocturnos", remove: (i) => without(i, "noOvernight") });
  if (k.noSelfTransfer) {
    chips.push({ id: "noSelfTransfer", label: "sin autoconexión", remove: (i) => without(i, "noSelfTransfer") });
  }
  return chips;
}
