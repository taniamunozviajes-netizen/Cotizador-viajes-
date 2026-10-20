/**
 * refineIntent — refinamiento conversacional del pedido (Fase 2, "chat").
 *
 * Toma la intención ACTUAL + una frase del vendedor ("bajá a USD 4000", "sin escalas
 * largas", "una semana antes") y devuelve la intención AJUSTADA + la lista de cambios
 * (para el hilo tipo chat). PURO y DETERMINISTA: parsea patrones frecuentes en español
 * rioplatense con regex.
 *
 * Reglas de seguridad (auditoría del copiloto 2026-10-20, H1/H2/T1.3):
 *  - COBERTURA: cada patrón "consume" el texto que reconoce. Si queda un número o una
 *    fecha sin consumir, la frase NO se aplica (`understood:false`) y lo reconocido
 *    queda en `partial` para preguntar "¿quisiste decir…?". Así "salir el 10, 11 o 12 y
 *    volver entre 15 y 20 días después" ya no se lee como "salida corrida 20 días".
 *  - MATIZ: "priorizá directos, pero…" / "si ahorra" es una PREFERENCIA (peso), no un
 *    filtro que esconde opciones.
 *  - Los cambios de fecha u origen piden confirmación (`needsConfirmation`): la UI los
 *    muestra como diff antes de aplicarlos.
 */

import type { QuoteIntent } from "./session";
import type { Constraints, PreferenceProfile } from "@/lib/scoring/types";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import { PER_PERSON } from "@/lib/ai/parseBrief";
import { cityToIata } from "@/lib/ai/cityIata";
import { todayInAgencyTz } from "@/lib/dates";
import { applyWeekdayPhrase, hasWeekdaySignal, parseWeekdayPhrase, weekdayChangeText } from "./constraints";

export interface RefineResult {
  /** Intención ajustada (igual a la actual si no se entendió). */
  intent: QuoteIntent;
  /** Cambios aplicados, en texto (para mostrar en el hilo). Vacío si no entendió. */
  changes: string[];
  /** true si se reconoció la frase COMPLETA (sin números ni fechas sueltos). */
  understood: boolean;
  /** Números o fechas que quedaron sin interpretar (por eso no se aplicó). */
  unparsed: string[];
  /**
   * Lo que sí se reconoció cuando quedó algo sin interpretar: base para preguntar
   * "¿quisiste decir…?". null si no se reconoció nada o si se entendió todo.
   */
  partial: { intent: QuoteIntent; changes: string[] } | null;
  /** El cambio toca fechas u origen: mostrar el diff y aplicar recién con el OK. */
  needsConfirmation: boolean;
  /** Cambia lo que se busca (ruta, fechas, noches, pasajeros, escalas máximas). */
  affectsSearch: boolean;
}

export interface RefineOptions {
  /** "Hoy" (YYYY-MM-DD) para resolver un mes sin año. Default: hoy en la agencia. */
  today?: string;
}

/** Suma días a una fecha YYYY-MM-DD (UTC). */
function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];
const MONTH_RE = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|sept?iembre|setiembre|octubre|noviembre|diciembre";

/** 0..11 de un nombre de mes ("setiembre" y "septiembre" valen igual). */
function monthIndex(name: string): number {
  const n = name.toLowerCase();
  return n.startsWith("set") || n.startsWith("sep") ? 8 : MONTHS.indexOf(n);
}

function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Próxima ocurrencia (desde `today`) del mes `month0`: año y mes. */
function nextMonthOccurrence(month0: number, today: string): { year: number; month0: number } {
  const ty = Number(today.slice(0, 4));
  const tm = Number(today.slice(5, 7)) - 1;
  return { year: month0 >= tm ? ty : ty + 1, month0 };
}

const NUM_WORDS: Record<string, number> = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9 };
const NUM = "\\d|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve";
const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : (NUM_WORDS[s] ?? NaN));

/** Un día del mes que NO es una cantidad de días/noches/semanas. */
const DAY = "(\\d{1,2})(?!\\d|[/.\\-]\\d|\\s*(?:d[ií]as?|noches?|semanas?))";

/**
 * Aplica el refinamiento. Determinista. Base = intención actual (clonada superficial);
 * las preferencias se preservan y solo se tocan las claves mencionadas.
 */
export function refineIntent(current: QuoteIntent, phrase: string, opts: RefineOptions = {}): RefineResult {
  const t = phrase.toLowerCase().trim();
  const changes: string[] = [];

  // --- Cobertura: qué partes del texto ya se interpretaron ------------------
  const used: boolean[] = new Array(t.length).fill(false);
  /** Primer match del regex que no pise texto ya consumido; lo marca como consumido. */
  const take = (re: RegExp): RegExpExecArray | null => {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (let m = g.exec(t); m; m = g.exec(t)) {
      if (m[0].length === 0) {
        g.lastIndex++;
        continue;
      }
      const span = used.slice(m.index, m.index + m[0].length);
      if (span.some(Boolean)) continue;
      for (let i = m.index; i < m.index + m[0].length; i++) used[i] = true;
      return m;
    }
    return null;
  };

  // Clon de trabajo (no muta la entrada).
  const intent: QuoteIntent = { ...current };
  const basePrefs: PreferenceProfile = current.preferences ?? { weights: { ...DEFAULT_WEIGHTS } };
  const weights = { ...basePrefs.weights };
  let constraints: Constraints = { ...(basePrefs.constraints ?? {}) };
  const unresolved: string[] = [];

  // --- Presupuesto: "bajá/hasta/máximo/presupuesto/≤ ... N [por persona]" ----
  if (/\b(baj|presupuesto|hasta|m[aá]ximo|tope|no m[aá]s de|menos de|por debajo de)|≤|<=/.test(t)) {
    const m = take(/(?:(?:us\$|u\$s|usd|\$)\s*)?(\d{1,3}(?:[.,]\d{3})+|\d{3,6})(?:\s*(?:usd|us\$|u\$s|d[oó]lares))?/);
    if (m) {
      const amount = Number(m[1].replace(/[.,]/g, ""));
      constraints.budgetUsdMax = amount;
      const per = take(new RegExp(PER_PERSON.source, "i"));
      constraints.budgetPer = per ? "person" : "total";
      changes.push(`presupuesto ≤ US$${amount}${per ? " por persona" : ""}`);
    }
  }

  // --- Escalas: restricción ("sin escalas") o PREFERENCIA ("priorizá directos, pero…") ---
  const softStops =
    /\b(prioriz|prefer|mejor si|ideal(mente)?|en lo posible|de ser posible|si se puede|si ahorra|si es m[aá]s barato|pero|salvo|aunque|si conviene)/.test(t);
  if (/\b(sin escalas?|directos?|vuelo directo|no escalas)\b/.test(t)) {
    if (softStops) {
      weights.stops = Math.min(100, (weights.stops ?? DEFAULT_WEIGHTS.stops) + 20);
      // Si había un filtro de directos, el matiz lo levanta: se ven también las con escala.
      if (constraints.maxStops === 0) constraints.maxStops = null;
      changes.push("prioriza vuelos directos (sin descartar los que tienen escala)");
    } else {
      constraints.maxStops = 0;
      changes.push("solo vuelos directos");
    }
  } else if (/\b(1|una)\s*escala\b/.test(t) || /\bmenos escalas\b/.test(t)) {
    take(/\b1\s*escala\b/);
    constraints.maxStops = 1;
    changes.push("máximo 1 escala");
  }

  // --- Escalas largas / nocturno / autoconexión (blandos) ------------------
  if (/\bescalas? largas?\b/.test(t) || /\blayover\b/.test(t)) {
    constraints.maxLayoverHours = 4;
    changes.push("sin escalas largas (≤ 4h)");
  }
  if (/\b(sin nocturnos?|sin red-?eye|nada de nocturnos?)\b/.test(t)) {
    constraints.noOvernight = true;
    changes.push("sin vuelos nocturnos");
  }
  if (/\b(sin autoconexi[oó]n|sin autoconexiones|sin self-?transfer)\b/.test(t)) {
    constraints.noSelfTransfer = true;
    changes.push("sin autoconexión");
  }

  // --- Estadía en días: "volver entre 15 y 20 días después" = 15–20 noches ----
  const stay =
    take(/\b(?:volver|volviendo|regresar|vuelta|quedarse|quedar|estad[ií]a)\b[^\d]{0,25}?(?:entre\s+)?(\d{1,2})\s*(?:y|a|-|al)\s*(\d{1,2})\s*d[ií]as?(?:\s+(?:despu[eé]s|m[aá]s tarde))?/) ??
    take(/(?:entre\s+)?(\d{1,2})\s*(?:y|a|-|al)\s*(\d{1,2})\s*d[ií]as?\s+(?:despu[eé]s|m[aá]s tarde)/);
  if (stay) {
    const a = Number(stay[1]);
    const b = Number(stay[2]);
    intent.nightsRange = { min: Math.max(1, Math.min(a, b)), max: Math.max(1, a, b) };
    changes.push(`estadía ${intent.nightsRange.min}-${intent.nightsRange.max} noches`);
  }

  // --- Noches: "X a Y noches" | "X noches" ---------------------------------
  const nightsRange = take(/(\d{1,2})\s*(?:a|y|-|hasta)\s*(\d{1,2})\s*noch\w*/);
  const nightsSingle = nightsRange ? null : take(/(\d{1,2})\s*noch\w*/);
  if (nightsRange) {
    const min = Number(nightsRange[1]);
    const max = Number(nightsRange[2]);
    intent.nightsRange = { min: Math.max(1, Math.min(min, max)), max: Math.max(1, Math.max(min, max)) };
    changes.push(`noches ${intent.nightsRange.min}-${intent.nightsRange.max}`);
  } else if (nightsSingle) {
    const n = Math.max(1, Number(nightsSingle[1]));
    intent.nightsRange = { min: n, max: n };
    changes.push(`${n} noches`);
  }

  // --- Días puntuales de salida: "salir el 10, 11 o 12 [de abril]" ----------
  const today = opts.today ?? todayInAgencyTz();
  const dayList = take(
    new RegExp(
      `\\b(?:salir|salida|saliendo|sale|salgo|salimos|partir)\\s+(?:el\\s+|los\\s+(?:d[ií]as\\s+)?|entre\\s+el\\s+)?${DAY}((?:\\s*(?:,|y|o|al?)\\s*(?:el\\s+)?\\d{1,2}(?!\\d|[/.\\-]\\d|\\s*(?:d[ií]as?|noches?|semanas?)))*)(?:\\s+de\\s+(${MONTH_RE}))?`,
    ),
  );
  if (dayList) {
    const days = [Number(dayList[1]), ...(dayList[2].match(/\d{1,2}/g) ?? []).map(Number)].filter((d) => d >= 1 && d <= 31);
    const ref = dayList[3]
      ? nextMonthOccurrence(monthIndex(dayList[3]), today)
      : current.dateWindow?.start
        ? { year: Number(current.dateWindow.start.slice(0, 4)), month0: Number(current.dateWindow.start.slice(5, 7)) - 1 }
        : nextMonthOccurrence(Number(today.slice(5, 7)) - 1, today);
    const last = daysInMonth(ref.year, ref.month0);
    const ok = days.filter((d) => d <= last);
    if (ok.length) {
      const lo = Math.min(...ok);
      const hi = Math.max(...ok);
      const start = `${ref.year}-${pad(ref.month0 + 1)}-${pad(lo)}`;
      intent.dateWindow = { start, windowDays: hi - lo + 1 };
      const gaps = hi - lo + 1 > ok.length;
      changes.push(
        `salida ${ok.length > 1 ? `entre el ${pad(lo)}/${pad(ref.month0 + 1)} y el ${pad(hi)}/${pad(ref.month0 + 1)}` : `el ${pad(lo)}/${pad(ref.month0 + 1)}`}` +
          (gaps ? " (incluye los días intermedios)" : ""),
      );
    }
  }

  // --- Mes: "probá abril", "en mayo" → todo ese mes --------------------------
  if (!dayList) {
    const month = take(new RegExp(`\\b(${MONTH_RE})\\b`));
    if (month) {
      const { year, month0 } = nextMonthOccurrence(monthIndex(month[1]), today);
      const first = `${year}-${pad(month0 + 1)}-01`;
      const start = first < today ? today : first;
      const windowDays = daysInMonth(year, month0) - Number(start.slice(8, 10)) + 1;
      intent.dateWindow = { start, windowDays };
      changes.push(`salida en ${MONTHS[month0]} ${year} (${start.slice(8, 10)}/${pad(month0 + 1)} al ${daysInMonth(year, month0)}/${pad(month0 + 1)})`);
    }
  }

  // --- Fechas relativas: "una semana antes/después", "N días antes/después" ----
  if (current.dateWindow?.start && !dayList) {
    const week = take(/\b(?:una semana|7 d[ií]as)\s+(antes|despu[eé]s|m[aá]s tarde)\b/);
    const nDays = week ? null : take(/\b(\d{1,2})\s*d[ií]as?\s+(antes|despu[eé]s|m[aá]s tarde)\b/);
    let delta = 0;
    if (week) delta = week[1] === "antes" ? -7 : 7;
    else if (nDays) delta = (nDays[2] === "antes" ? -1 : 1) * Number(nDays[1]);
    if (delta !== 0) {
      const start = shiftDate(current.dateWindow.start, delta);
      intent.dateWindow = { start, windowDays: current.dateWindow.windowDays };
      changes.push(`salida ${delta < 0 ? "adelantada" : "corrida"} ${Math.abs(delta)} días → ${start}`);
    }
  }

  // --- Ventana de salida: "más días", "ventana N días" ---------------------
  const windowN = current.dateWindow?.start ? take(/ventana\s+(?:de\s+)?(\d{1,2})\s*d[ií]as?/) : null;
  if (windowN && current.dateWindow?.start) {
    const wd = Math.max(1, Math.min(60, Number(windowN[1])));
    intent.dateWindow = { start: intent.dateWindow?.start ?? current.dateWindow.start, windowDays: wd };
    changes.push(`ventana ${wd} días`);
  } else if (/\b(m[aá]s d[ií]as|ventana m[aá]s amplia|ampli[aá]\s+la ventana)\b/.test(t) && current.dateWindow?.start) {
    const wd = Math.min(60, (current.dateWindow.windowDays ?? 30) + 14);
    intent.dateWindow = { start: intent.dateWindow?.start ?? current.dateWindow.start, windowDays: wd };
    changes.push(`ventana ampliada a ${wd} días`);
  }

  // --- Prioridad de precio: "más barato" / "priorizá precio" ---------------
  if (/\b(m[aá]s barato|priori[cz][aá]\s+(el\s+)?precio|lo m[aá]s econ[oó]mico)\b/.test(t)) {
    weights.price = Math.min(100, (weights.price ?? DEFAULT_WEIGHTS.price) + 20);
    changes.push("prioriza más el precio");
  }

  // --- Pasajeros: "para 3 adultos", "dos adultos y un niño" -----------------
  const adults = take(new RegExp(`\\b(${NUM})\\s+adult[oa]s?\\b`));
  const kids = take(new RegExp(`\\b(${NUM})\\s+(?:niñ[oa]s?|menor(?:es)?|chic[oa]s?)\\b`));
  const babies = take(new RegExp(`\\b(${NUM})\\s+beb[eé]s?\\b`));
  if (adults || kids || babies) {
    const p = current.passengers ?? { adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 };
    const next = { ...p };
    if (adults && toNum(adults[1]) >= 1) next.adults = Math.min(9, toNum(adults[1]));
    if (kids && toNum(kids[1]) >= 0) next.children = Math.min(9, toNum(kids[1]));
    if (babies && toNum(babies[1]) >= 0) next.infantsOnLap = Math.min(9, toNum(babies[1]));
    intent.passengers = next;
    changes.push(paxLabel(next));
  }

  // --- Origen: "cambiá el origen a Córdoba", "desde TUC", "saliendo de Rosario" ---
  const origin = take(
    /\b(cambi[aá]\s+el\s+origen\s+(?:a|por)|origen\s*(?:a|en|:|=)?|desde|saliendo\s+(?:de|desde)|salgo\s+de|sale\s+de)\s+([a-záéíóúñü][a-záéíóúñü ]{1,30}?)(?=\s*(?:[,.;!?]|$)|\s+(?:y|para|con|el|la|en|a|al)\s)/,
  );
  if (origin) {
    const name = origin[2].trim();
    const code = cityToIata(name) ?? (/^[a-z]{3}$/.test(name) ? name.toUpperCase() : null);
    const explicit = /origen/.test(origin[1]);
    if (code && current.route) {
      if (current.route.origins.join(",") !== code) {
        intent.route = { origins: [code], destinations: intent.route?.destinations ?? current.route.destinations };
        changes.push(`origen ${code}`);
      }
    } else if (explicit) {
      unresolved.push(name); // "origen <algo que no reconozco>": no se aplica en silencio
    } else {
      for (let i = origin.index; i < origin.index + origin[0].length; i++) used[i] = false; // no era un origen
    }
  }

  // --- Sacar un destino: "sacá BCN" / "quitá MAD" --------------------------
  const removeDest = take(/\b(?:sac[aá]|quit[aá]|elimin[aá])\s+([a-z]{3})\b/);
  if (removeDest && current.route) {
    const code = removeDest[1].toUpperCase();
    const destinations = (intent.route ?? current.route).destinations.filter((d) => d.toUpperCase() !== code);
    if (destinations.length !== current.route.destinations.length) {
      intent.route = { origins: (intent.route ?? current.route).origins, destinations };
      changes.push(`sacar destino ${code}`);
    }
  }
  // --- Sumar un destino por IATA: "sumá FCO" / "agregá LIS" ----------------
  const addDest = take(/\b(?:sum[aá]|agreg[aá]|añad[ií])\s+([a-z]{3})\b/);
  if (addDest && current.route) {
    const code = addDest[1].toUpperCase();
    const route = intent.route ?? current.route;
    if (!route.destinations.map((d) => d.toUpperCase()).includes(code)) {
      intent.route = { origins: route.origins, destinations: [...route.destinations, code] };
      changes.push(`agregar destino ${code}`);
    }
  }

  // --- Días de la semana: "no puede salir un domingo", "sí puede volver el sábado" ---
  const days = parseWeekdayPhrase(phrase);
  if (hasWeekdaySignal(days)) {
    constraints = applyWeekdayPhrase(constraints, days);
    changes.push(...weekdayChangeText(days));
  }

  // Las preferencias se tocan solo si algo de ellas cambió (si no, quedan como estaban).
  const prefsChanged =
    JSON.stringify(weights) !== JSON.stringify(basePrefs.weights) ||
    JSON.stringify(constraints) !== JSON.stringify(basePrefs.constraints ?? {});
  if (prefsChanged) intent.preferences = { weights, constraints };

  // --- ¿Quedó algún número o fecha sin interpretar? -------------------------
  const leftover = t
    .split("")
    .map((ch, i) => (used[i] ? " " : ch))
    .join("");
  const unparsed = [
    ...(leftover.match(/\d+(?:[/.\-:]\d+)*/g) ?? []),
    ...(leftover.match(new RegExp(`\\b(?:${MONTH_RE})\\b`, "g")) ?? []),
    ...unresolved,
  ];

  const recognized = changes.length > 0;
  if (unparsed.length > 0) {
    return {
      intent: current,
      changes: [],
      understood: false,
      unparsed,
      partial: recognized ? { intent, changes } : null,
      needsConfirmation: false,
      affectsSearch: false,
    };
  }

  const dateChanged = JSON.stringify(intent.dateWindow) !== JSON.stringify(current.dateWindow);
  const originChanged = JSON.stringify(intent.route?.origins) !== JSON.stringify(current.route?.origins);
  const affectsSearch =
    dateChanged ||
    originChanged ||
    JSON.stringify(intent.route) !== JSON.stringify(current.route) ||
    JSON.stringify(intent.nightsRange) !== JSON.stringify(current.nightsRange) ||
    JSON.stringify(intent.passengers) !== JSON.stringify(current.passengers) ||
    (constraints.maxStops ?? null) !== (current.preferences?.constraints?.maxStops ?? null);

  return {
    intent: recognized ? intent : current,
    changes,
    understood: recognized,
    unparsed: [],
    partial: null,
    needsConfirmation: recognized && (dateChanged || originChanged),
    affectsSearch: recognized && affectsSearch,
  };
}

function paxLabel(p: NonNullable<QuoteIntent["passengers"]>): string {
  const parts = [`${p.adults} ${p.adults === 1 ? "adulto" : "adultos"}`];
  if (p.children) parts.push(`${p.children} ${p.children === 1 ? "niño" : "niños"}`);
  const babies = p.infantsInSeat + p.infantsOnLap;
  if (babies) parts.push(`${babies} ${babies === 1 ? "bebé" : "bebés"}`);
  return parts.join(", ");
}

const fmt = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;

function windowLabel(w: QuoteIntent["dateWindow"]): string {
  if (!w?.start) return "sin fecha";
  const end = shiftDate(w.start, Math.max(1, w.windowDays) - 1);
  return w.windowDays > 1 ? `${fmt(w.start)} – ${fmt(end)}` : fmt(w.start);
}

/**
 * Diff legible entre dos intenciones (para la propuesta confirmable del hilo):
 * una línea "Campo: antes → después" por cada cosa que cambia lo que se busca.
 */
export function intentDiff(before: QuoteIntent, after: QuoteIntent): string[] {
  const out: string[] = [];
  const o1 = before.route?.origins.join(", ") ?? "";
  const o2 = after.route?.origins.join(", ") ?? "";
  if (o1 !== o2) out.push(`Origen: ${o1 || "—"} → ${o2 || "—"}`);
  const d1 = before.route?.destinations.join(", ") ?? "";
  const d2 = after.route?.destinations.join(", ") ?? "";
  if (d1 !== d2) out.push(`Destinos: ${d1 || "—"} → ${d2 || "—"}`);
  if (JSON.stringify(before.dateWindow) !== JSON.stringify(after.dateWindow)) {
    out.push(`Salida: ${windowLabel(before.dateWindow)} → ${windowLabel(after.dateWindow)}`);
  }
  if (JSON.stringify(before.nightsRange) !== JSON.stringify(after.nightsRange)) {
    const n = (r: QuoteIntent["nightsRange"]) => (r ? (r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`) : "—");
    out.push(`Noches: ${n(before.nightsRange)} → ${n(after.nightsRange)}`);
  }
  if (JSON.stringify(before.passengers) !== JSON.stringify(after.passengers) && after.passengers) {
    out.push(`Pasajeros: ${before.passengers ? paxLabel(before.passengers) : "—"} → ${paxLabel(after.passengers)}`);
  }
  return out;
}

/** Solo las claves de la intención que cambiaron (para aplicar sin pisar lo demás). */
export function intentPatch(before: QuoteIntent, after: QuoteIntent): Partial<QuoteIntent> {
  const patch: Partial<QuoteIntent> = {};
  for (const k of ["route", "dateWindow", "nightsRange", "passengers", "preferences"] as const) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) (patch as Record<string, unknown>)[k] = after[k];
  }
  return patch;
}
