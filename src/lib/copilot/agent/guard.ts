/**
 * Guarda numérica del agente (T3.5): todo PRECIO de la respuesta (un monto con
 * "US$", "USD" o "$") tiene que salir de lo que el modelo VIO en el turno
 * (resultados de las tools, el estado serializado, el pedido de la vendedora). Reusa
 * `validateNumbers` de la IA que explica, aplicado a los montos.
 *
 * Por qué solo los montos: en el banco de modelos, el 100 % de los rechazos sobre el
 * texto entero fueron fechas derivadas ("10/05/27", el fin de una ventana) o conteos,
 * no precios; el riesgo que se quiere cortar es el precio inventado.
 *
 * Qué se permite, a partir de cada número visto:
 *  - el número (entero, redondeado, piso, techo) y sus centavos ("US$ 1.234,50");
 *  - si parece minutos, las horas y los minutos sueltos ("6 h 40 min");
 *  - las diferencias entre precios vistos del mismo tipo (total con total, por persona con
 *    por persona: "US$ 80 más que la más barata");
 *  - los dígitos de los textos vistos (fechas 2027-03-12 → 2027, 3, 12; horarios);
 *  - los conteos chicos (0–10).
 * El precio por persona NO se calcula acá: las tools lo devuelven explícito
 * (`perPersonUsd`, ajuste 2 de la eval), así la guarda acepta los dos sin cálculos sueltos.
 * Lo último mostrado (`ShownItem`, de turnos anteriores) no entra al conjunto general:
 * un monto de ahí vale solo si la MISMA oración cita su id (o su etiqueta) y es su precio
 * vigente, total o por persona (ajuste 1 de la eval). Si la oración no cita ninguno, vale
 * el citado en la oración anterior más cercana del mismo párrafo. Entre lo citado en las
 * dos oraciones, también la diferencia de precios del mismo tipo.
 * Conservador a propósito: preferir el fallback determinista antes que un número inventado.
 */

import { numbersInText } from "@/lib/ai/factsheet";
import type { ShownItem } from "../state";

const PRICE_KEY = /price|usd|min$|max$|median|p25|p75|delta|saving|total|cost|budget/i;
const MAX_PRICES_FOR_DELTAS = 80;

export class AllowedNumbers {
  readonly set = new Set<number>();
  /** Precios vistos, por tipo: las diferencias solo se permiten entre montos del mismo tipo. */
  private prices = { total: [] as number[], perPerson: [] as number[] };

  constructor() {
    for (let i = 0; i <= 10; i++) this.set.add(i);
  }

  addNumber(v: number, key = ""): void {
    if (!Number.isFinite(v)) return;
    const a = Math.abs(v);
    for (const n of [a, Math.round(a), Math.floor(a), Math.ceil(a), Math.round((a % 1) * 100)]) this.set.add(n);
    if (Number.isInteger(a) && a >= 60) {
      this.set.add(Math.floor(a / 60));
      this.set.add(Math.round(a / 60));
      this.set.add(a % 60);
    }
    const list = /perPerson/i.test(key) ? this.prices.perPerson : this.prices.total;
    if (PRICE_KEY.test(key) && list.length < MAX_PRICES_FOR_DELTAS) list.push(a);
  }

  addText(s: string): void {
    for (const n of numbersInText(s)) this.set.add(n);
    // Los dígitos pegados a letras (ids, fechas con guiones) también los vio el modelo.
    for (const m of s.match(/\d+/g) ?? []) this.set.add(Number(m));
  }

  /** Recorre un valor JSON (output de una tool, el estado) y suma todo lo que tiene. */
  addValue(v: unknown, key = "", depth = 0): void {
    if (depth > 12 || v === null || v === undefined) return;
    if (typeof v === "number") this.addNumber(v, key);
    else if (typeof v === "string") this.addText(v);
    else if (Array.isArray(v)) for (const x of v) this.addValue(x, key, depth + 1);
    else if (typeof v === "object") for (const [k, x] of Object.entries(v)) this.addValue(x, k, depth + 1);
  }

  /** Cierra el conjunto: suma las diferencias entre los precios vistos del mismo tipo. */
  seal(): Set<number> {
    for (const list of [this.prices.total, this.prices.perPerson]) {
      const p = [...new Set(list)];
      for (let i = 0; i < p.length; i++)
        for (let j = i + 1; j < p.length; j++) {
          const d = Math.abs(p[i] - p[j]);
          for (const n of [Math.round(d), Math.floor(d), Math.ceil(d), Math.abs(Math.round(p[i]) - Math.round(p[j]))]) this.set.add(n);
        }
    }
    return this.set;
  }
}

export interface GuardVerdict {
  ok: boolean;
  /** Números del texto que no salen de ningún dato del turno. */
  unsupported: number[];
}

/** Un monto de dinero del texto ("US$ 1.234,50", "USD 900", "$ 80"); el grupo 1 es el número tal cual. */
const PRICE_MENTION = /(?:US\$|U\$S|USD|\$)\s?(\d[\d.,]*\d|\d)/gi;

/** Límites [inicio, fin) de la oración que contiene la posición `at` (corta en ". ", "!", "?", ";" o salto de línea). */
function sentenceBounds(text: string, at: number): [number, number] {
  const ends = /[.!?;](?=\s|$)|\n/g;
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(ends)) {
    const i = m.index ?? 0;
    if (i < at) start = i + 1;
    else {
      end = i;
      break;
    }
  }
  return [start, end];
}

const citesItem = (sentence: string, it: ShownItem) => sentence.includes(it.id) || (it.label !== "" && sentence.includes(it.label));

/**
 * Lo mostrado que cita la oración del monto (`here`) y el de la oración anterior más cercana
 * del mismo párrafo que cita algo (`before`): "Volvemos a ignav-x. Sale US$ 2.279."
 */
function citedAround(text: string, at: number, shown: ShownItem[]): { here: ShownItem[]; before: ShownItem[] } {
  let [start, end] = sentenceBounds(text, at);
  const here = shown.filter((it) => citesItem(text.slice(start, end), it));
  while (start > 0 && text[start - 1] !== "\n") {
    [start, end] = sentenceBounds(text, start - 1);
    const before = shown.filter((it) => citesItem(text.slice(start, end), it));
    if (before.length) return { here, before };
  }
  return { here, before: [] };
}

/** Los números con que se puede citar el precio vigente de algo mostrado (total y por persona). */
function shownAmounts(it: ShownItem): Set<number> {
  const out = new Set<number>();
  for (const a of [it.totalUsd, it.perPersonUsd]) {
    if (a === null) continue;
    for (const n of [a, Math.round(a), Math.floor(a), Math.ceil(a), Math.round((a % 1) * 100)]) out.add(n);
  }
  return out;
}

/** Diferencias entre lo mostrado citado en la misma oración, del mismo tipo ("US$ 179 más cara que ignav-x"). */
function shownDeltas(cited: ShownItem[]): number[] {
  const out: number[] = [];
  for (const key of ["totalUsd", "perPersonUsd"] as const)
    for (let i = 0; i < cited.length; i++)
      for (let j = i + 1; j < cited.length; j++) {
        const [a, b] = [cited[i][key], cited[j][key]];
        if (a === null || b === null) continue;
        const d = Math.abs(a - b);
        out.push(Math.round(d), Math.floor(d), Math.ceil(d), Math.abs(Math.round(a) - Math.round(b)));
      }
  return out;
}

export function checkNumbers(text: string, allowed: Set<number>, shown: ShownItem[] = []): GuardVerdict {
  const unsupported: number[] = [];
  for (const m of text.matchAll(PRICE_MENTION)) {
    const missing = numbersInText(m[1]).filter((n) => !allowed.has(n));
    if (!missing.length) continue;
    // El precio: de lo citado en la oración (o, si no cita nada, en la anterior). La diferencia:
    // entre lo citado en las dos ("Cuesta US$ 2.279. Es US$ 179 más que ignav-y.").
    const { here, before } = citedAround(text, m.index ?? 0, shown);
    const priced = here.length ? here : before;
    const ok = new Set([...priced.flatMap((it) => [...shownAmounts(it)]), ...shownDeltas([...new Set([...here, ...before])])]);
    for (const n of missing) if (!ok.has(n)) unsupported.push(n);
  }
  return unsupported.length ? { ok: false, unsupported: [...new Set(unsupported)] } : { ok: true, unsupported: [] };
}
