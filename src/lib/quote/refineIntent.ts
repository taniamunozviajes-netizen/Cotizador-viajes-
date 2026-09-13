/**
 * refineIntent — refinamiento conversacional del research (Fase 2, "chat").
 *
 * Toma la intención ACTUAL + una frase del vendedor ("bajá a USD 4000", "sin escalas
 * largas", "una semana antes") y devuelve la intención AJUSTADA + la lista de cambios
 * aplicados (para el hilo tipo chat). PURO y DETERMINISTA: parsea patrones frecuentes
 * en español rioplatense con regex; lo que no entiende lo reporta (`understood:false`)
 * sin romper nada.
 *
 * Futuro (Fase 3 híbrida): esta MISMA firma puede respaldarse con un LLM para frases
 * libres; hoy el determinista cubre lo común y es reproducible.
 */

import type { QuoteIntent } from "./session";
import type { Constraints, PreferenceProfile } from "@/lib/scoring/types";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import { applyWeekdayPhrase, hasWeekdaySignal, parseWeekdayPhrase, weekdayChangeText } from "./constraints";

export interface RefineResult {
  intent: QuoteIntent;
  /** Cambios aplicados, en texto (para mostrar en el hilo). Vacío si no entendió. */
  changes: string[];
  /** true si se reconoció al menos una instrucción. */
  understood: boolean;
}

/** Suma días a una fecha YYYY-MM-DD (UTC). */
function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Primer número entero "grande" del texto (presupuesto), ignorando separadores. */
function firstAmount(t: string): number | null {
  const m = t.replace(/[.,](?=\d{3}\b)/g, "").match(/\d{3,}/);
  return m ? Number(m[0]) : null;
}

/**
 * Aplica el refinamiento. Determinista. Base = intención actual (clonada superficial);
 * las preferencias se preservan y solo se tocan las claves mencionadas.
 */
export function refineIntent(current: QuoteIntent, phrase: string): RefineResult {
  const t = phrase.toLowerCase().trim();
  const changes: string[] = [];

  // Clon de trabajo (no muta la entrada).
  const intent: QuoteIntent = { ...current };
  const basePrefs: PreferenceProfile = current.preferences ?? { weights: { ...DEFAULT_WEIGHTS } };
  const weights = { ...basePrefs.weights };
  let constraints: Constraints = { ...(basePrefs.constraints ?? {}) };

  // --- Presupuesto: "bajá/hasta/máximo/presupuesto ... N" -------------------
  if (/\b(baj|presupuesto|hasta|m[aá]ximo|tope|no m[aá]s de|menos de)\b/.test(t) && /\d/.test(t)) {
    const amount = firstAmount(t);
    if (amount) {
      constraints.budgetUsdMax = amount;
      changes.push(`presupuesto ≤ US$${amount}`);
    }
  }

  // --- Escalas -------------------------------------------------------------
  if (/\b(sin escalas?|directos?|vuelo directo|no escalas)\b/.test(t)) {
    constraints.maxStops = 0;
    changes.push("solo vuelos directos");
  } else if (/\b(1|una)\s*escala\b/.test(t) || /\bmenos escalas\b/.test(t)) {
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

  // --- Noches: "X a Y noches" | "X noches" ---------------------------------
  const nightsRange = t.match(/(\d{1,2})\s*(?:a|y|-|hasta)\s*(\d{1,2})\s*noch/);
  const nightsSingle = t.match(/(\d{1,2})\s*noch/);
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

  // --- Fechas: "una semana antes/después", "N días antes/después" ----------
  if (current.dateWindow?.start) {
    const weekBefore = /\b(una semana|7 d[ií]as)\s+antes\b/.test(t);
    const weekAfter = /\b(una semana|7 d[ií]as)\s+(despu[eé]s|m[aá]s tarde)\b/.test(t);
    const nDays = t.match(/\b(\d{1,2})\s*d[ií]as?\s+(antes|despu[eé]s)\b/);
    let delta = 0;
    if (weekBefore) delta = -7;
    else if (weekAfter) delta = 7;
    else if (nDays) delta = (nDays[2].startsWith("antes") ? -1 : 1) * Number(nDays[1]);
    if (delta !== 0) {
      const start = shiftDate(current.dateWindow.start, delta);
      intent.dateWindow = { start, windowDays: current.dateWindow.windowDays };
      changes.push(`salida ${delta < 0 ? "adelantada" : "corrida"} ${Math.abs(delta)} días → ${start}`);
    }
  }

  // --- Ventana de salida: "más días", "ventana N días" ---------------------
  const windowN = t.match(/ventana\s+(?:de\s+)?(\d{1,2})\s*d[ií]as?/);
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

  // --- Sacar un destino: "sacá BCN" / "quitá MAD" --------------------------
  const removeDest = t.match(/\b(?:sac[aá]|quit[aá]|elimin[aá])\s+([a-z]{3})\b/);
  if (removeDest && current.route) {
    const code = removeDest[1].toUpperCase();
    const destinations = current.route.destinations.filter((d) => d.toUpperCase() !== code);
    if (destinations.length !== current.route.destinations.length) {
      intent.route = { origins: current.route.origins, destinations };
      changes.push(`sacar destino ${code}`);
    }
  }
  // --- Sumar un destino por IATA: "sumá FCO" / "agregá LIS" ----------------
  const addDest = t.match(/\b(?:sum[aá]|agreg[aá]|añad[ií])\s+([a-z]{3})\b/);
  if (addDest && current.route) {
    const code = addDest[1].toUpperCase();
    if (!current.route.destinations.map((d) => d.toUpperCase()).includes(code)) {
      intent.route = { origins: current.route.origins, destinations: [...current.route.destinations, code] };
      changes.push(`agregar destino ${code}`);
    }
  }

  // --- Días de la semana: "no puede salir un domingo", "sí puede volver el sábado" ---
  const days = parseWeekdayPhrase(phrase);
  if (hasWeekdaySignal(days)) {
    constraints = applyWeekdayPhrase(constraints, days);
    changes.push(...weekdayChangeText(days));
  }

  // Persistí las preferencias solo si algo relacionado cambió (o ya existían).
  intent.preferences = { weights, constraints };

  return { intent, changes, understood: changes.length > 0 };
}
