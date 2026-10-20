/**
 * Guarda numérica del agente (T3.5): todo número de la respuesta tiene que salir de
 * lo que el modelo VIO en el turno (resultados de las tools, el estado serializado,
 * el pedido de la vendedora). Reusa `validateNumbers` de la IA que explica.
 *
 * Qué se permite, a partir de cada número visto:
 *  - el número (entero, redondeado, piso, techo) y sus centavos ("US$ 1.234,50");
 *  - si parece minutos, las horas y los minutos sueltos ("6 h 40 min");
 *  - las diferencias entre precios vistos ("US$ 80 más que la más barata");
 *  - los dígitos de los textos vistos (fechas 2027-03-12 → 2027, 3, 12; horarios);
 *  - los conteos chicos (0–10).
 * Conservador a propósito: preferir el fallback determinista antes que un número inventado.
 */

import { numbersInText, validateNumbers } from "@/lib/ai/factsheet";

const PRICE_KEY = /price|usd|min$|max$|median|p25|p75|delta|saving|total|cost|budget/i;
const MAX_PRICES_FOR_DELTAS = 80;

export class AllowedNumbers {
  readonly set = new Set<number>();
  private prices: number[] = [];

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
    if (PRICE_KEY.test(key) && this.prices.length < MAX_PRICES_FOR_DELTAS) this.prices.push(a);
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

  /** Cierra el conjunto: suma las diferencias entre los precios vistos. */
  seal(): Set<number> {
    const p = [...new Set(this.prices)];
    for (let i = 0; i < p.length; i++)
      for (let j = i + 1; j < p.length; j++) {
        const d = Math.abs(p[i] - p[j]);
        for (const n of [Math.round(d), Math.floor(d), Math.ceil(d), Math.abs(Math.round(p[i]) - Math.round(p[j]))]) this.set.add(n);
      }
    return this.set;
  }
}

export interface GuardVerdict {
  ok: boolean;
  /** Números del texto que no salen de ningún dato del turno. */
  unsupported: number[];
}

export function checkNumbers(text: string, allowed: Set<number>): GuardVerdict {
  if (validateNumbers(text, allowed)) return { ok: true, unsupported: [] };
  return { ok: false, unsupported: [...new Set(numbersInText(text).filter((n) => !allowed.has(n)))] };
}
