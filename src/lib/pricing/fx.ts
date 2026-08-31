/**
 * Normalización de moneda a USD (Fase F0.1 — IA-ready).
 *
 * USD es la MONEDA BASE del sistema: toda comparación, scoring y ranking se hace
 * sobre `priceUsd`. Este módulo convierte cualquier importe a USD de forma
 * DETERMINISTA y TRAZABLE (nunca lo hace la IA).
 *
 * Fuente de tasas HÍBRIDA (decisión de diseño):
 *   1) Tabla MANUAL (base confiable): `.runtime-settings.json` (panel) → env
 *      `FX_RATES_USD` → default incorporado. La agencia controla el número.
 *   2) Refresh OPCIONAL desde una API FX (a futuro): solo actualiza la tabla; no
 *      se consulta en caliente por búsqueda.
 *
 * Reglas duras:
 *   - Moneda SIN tasa en la tabla → `ok:false` (el consumidor la excluye del
 *     ranking y la marca `currencyMismatch`). NUNCA se adivina.
 *   - Tasa con `asOf` viejo (> STALE_AFTER_HOURS) → `stale:true` (igual convierte,
 *     pero se avisa).
 *
 * El núcleo (`convertToUsd`, `convert`) es PURO: recibe la tabla por parámetro y
 * es testeable sin tocar config. `getFxTable`/`toUsd` son los wrappers que leen
 * la configuración.
 */

import { fxConfig } from "@/lib/config";

/** Una tasa: cuántos USD vale 1 unidad de la moneda, con su fecha de referencia. */
export interface FxRate {
  /** USD por 1 unidad de la moneda. USD = 1. */
  usdPerUnit: number;
  /** Fecha de la tasa (ISO). Para detectar tasas viejas. */
  asOf: string;
}

/** Tabla de tasas con base USD. */
export interface FxTable {
  base: "USD";
  rates: Record<string, FxRate>;
}

/** Resultado de una conversión a USD (trazable). */
export interface FxResult {
  /** Importe en USD, o null si no se pudo convertir (moneda sin tasa). */
  amountUsd: number | null;
  /** Tasa usada (USD por unidad), o null si no se pudo. */
  rate: number | null;
  /** Fecha de la tasa usada, o null. */
  asOf: string | null;
  /** Moneda de origen (normalizada a MAYÚSCULAS). */
  currency: string;
  /** true si la tasa es más vieja que STALE_AFTER_HOURS. */
  stale: boolean;
  /** true si se pudo convertir (había tasa). */
  ok: boolean;
}

/** Horas tras las cuales una tasa se considera vieja. */
export const STALE_AFTER_HOURS = 48;

/**
 * Tabla DEFAULT incorporada (placeholders razonables). La agencia DEBE
 * sobreescribirla con tasas reales vía panel/env. `asOf` viejo a propósito para
 * que, sin configurar, las conversiones no-USD se marquen `stale` y se note.
 */
const DEFAULT_AS_OF = "2000-01-01T00:00:00.000Z";
const DEFAULT_RATES: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  BRL: 0.18,
  ARS: 0.00083,
  CLP: 0.00105,
  UYU: 0.025,
  MXN: 0.055,
};

/** Redondea a 2 decimales (mismo criterio que markup.ts). */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** true si `asOf` es más viejo que STALE_AFTER_HOURS respecto de `now`. */
function isStale(asOf: string, now: number): boolean {
  const t = Date.parse(asOf);
  if (!Number.isFinite(t)) return true;
  return now - t > STALE_AFTER_HOURS * 3_600_000;
}

/**
 * Convierte `amount` de `currency` a USD usando `table`. PURO. `now` inyectable
 * para tests de frescura. Devuelve trazabilidad completa (tasa, asOf, stale, ok).
 */
export function convertToUsd(
  table: FxTable,
  amount: number,
  currency: string,
  now: number = Date.now(),
): FxResult {
  const cur = (currency || "").trim().toUpperCase();
  const rate = table.rates[cur];
  if (!rate || !Number.isFinite(rate.usdPerUnit) || rate.usdPerUnit <= 0) {
    return { amountUsd: null, rate: null, asOf: null, currency: cur, stale: true, ok: false };
  }
  return {
    amountUsd: round2(amount * rate.usdPerUnit),
    rate: rate.usdPerUnit,
    asOf: rate.asOf,
    currency: cur,
    stale: isStale(rate.asOf, now),
    ok: true,
  };
}

/**
 * Convierte entre dos monedas cualesquiera vía USD (base). PURO. null si falta
 * alguna tasa.
 */
export function convert(
  table: FxTable,
  amount: number,
  from: string,
  to: string,
): number | null {
  const f = table.rates[(from || "").trim().toUpperCase()];
  const t = table.rates[(to || "").trim().toUpperCase()];
  if (!f || !t || t.usdPerUnit <= 0) return null;
  return round2((amount * f.usdPerUnit) / t.usdPerUnit);
}

/**
 * Construye la tabla efectiva: default ← env/panel (`fxConfig`). Las tasas
 * configuradas pisan las default y llevan el `asOf` configurado (o ahora).
 */
export function getFxTable(): FxTable {
  const cfg = fxConfig();
  const asOf = cfg.asOf || new Date().toISOString();
  const rates: Record<string, FxRate> = {};
  for (const [cur, usdPerUnit] of Object.entries(DEFAULT_RATES)) {
    rates[cur] = { usdPerUnit, asOf: DEFAULT_AS_OF };
  }
  for (const [cur, usdPerUnit] of Object.entries(cfg.ratesUsd)) {
    const c = cur.trim().toUpperCase();
    if (Number.isFinite(usdPerUnit) && usdPerUnit > 0) {
      rates[c] = { usdPerUnit, asOf };
    }
  }
  rates.USD = { usdPerUnit: 1, asOf }; // USD siempre 1, fresco.
  return { base: "USD", rates };
}

/** Conveniencia: convierte a USD usando la tabla configurada. */
export function toUsd(amount: number, currency: string, now?: number): FxResult {
  return convertToUsd(getFxTable(), amount, currency, now);
}
