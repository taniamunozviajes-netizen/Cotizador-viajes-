/**
 * Settings de runtime editables desde el panel (/configuracion).
 *
 * Se guardan en un archivo JSON local (`.runtime-settings.json`, gitignoreado) y
 * funcionan como OVERRIDE sobre las variables de entorno: `config.ts` lee primero
 * este override y, si un campo no está, cae al `.env`. Así la agencia cambia
 * proveedores / markup / POS / TTL sin editar env ni reiniciar.
 *
 * SOLO server (usa fs). Nunca importar desde componentes cliente.
 */

import fs from "node:fs";
import { writeFileAtomic } from "@/lib/fsAtomic";
import { dataPath } from "@/lib/dataDir";

export interface RuntimeSettings {
  /** Override de FLIGHTS_PROVIDERS (ids en orden). */
  flightsProviders?: string[];
  /** Override de HOTELS_PROVIDERS (ids en orden, ej. ["liteapi", "ola"]). */
  hotelsProviders?: string[];
  /** Markup fijo en USD sobre el neto de OLA (decisión de negocio: 200–300 USD). */
  olaMarkupFixedUsd?: number;
  /** Markup por defecto de hoteles (%). */
  markupDefaultPercent?: number;
  /** Markup por defecto de vuelos reservables (%). */
  flightMarkupPercent?: number;
  /** Mercado/POS por defecto (Ignav), ej. "US". */
  defaultMarket?: string;
  /** Moneda de cotización, ej. "USD". */
  defaultCurrency?: string;
  /** TTL del cache de búsquedas (minutos). */
  cacheTtlMinutes?: number;
  /** Punto de venta (sales city) de ITA Matrix, ej. "NYC". */
  itamxSalesCity?: string;
  /** Fuentes de EXPLORACIÓN de fechas, en orden de preferencia (ver `explorationSources`). */
  explorationSources?: string[];
  /** Tasas FX a USD (USD por 1 unidad de moneda), ej. {"ARS":0.00083,"EUR":1.08}. */
  fxRatesUsd?: Record<string, number>;
  /** Fecha de referencia de las tasas FX (ISO), ej. "2026-08-30T00:00:00.000Z". */
  fxAsOf?: string;
  /** Pesos por defecto del scoring (%), ej. {"price":50,"duration":15,...}. Parcial. */
  scoringWeights?: Record<string, number>;
  /** Cap de sobreprecio (fracción) para marcar "premium", ej. 0.25. */
  scoringPremiumUplift?: number;
  /** Tope de gasto del copiloto por pedido (US$, IA + proveedores). 0 = preguntar siempre. */
  copilotBudgetUsd?: number;
  /** Ahorro mínimo (US$) para que el copiloto avise de una alternativa cercana. */
  copilotSavingsUsd?: number;
  /** Horas tras las que un precio se re-verifica antes de cerrar la cotización. */
  copilotPriceTtlHours?: number;
}

const FILE = dataPath(".runtime-settings.json");

let cache: RuntimeSettings | null = null;
let cacheMtimeMs = -1;

/** Lee el override del disco (cacheado por mtime). {} si no existe o está roto. */
export function getSettings(): RuntimeSettings {
  let mtime = -1;
  try {
    mtime = fs.statSync(FILE).mtimeMs;
  } catch {
    cache = {};
    cacheMtimeMs = -1;
    return cache;
  }
  if (cache && mtime === cacheMtimeMs) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, "utf8")) as RuntimeSettings;
  } catch {
    cache = {};
  }
  cacheMtimeMs = mtime;
  return cache;
}

/** Campos permitidos (whitelist) para no escribir basura desde la API. */
const KEYS: (keyof RuntimeSettings)[] = [
  "flightsProviders",
  "hotelsProviders",
  "olaMarkupFixedUsd",
  "markupDefaultPercent",
  "flightMarkupPercent",
  "defaultMarket",
  "defaultCurrency",
  "cacheTtlMinutes",
  "itamxSalesCity",
  "explorationSources",
  "fxRatesUsd",
  "fxAsOf",
  "scoringWeights",
  "scoringPremiumUplift",
  "copilotBudgetUsd",
  "copilotSavingsUsd",
  "copilotPriceTtlHours",
];

/** Mergea un patch sobre el override actual, lo persiste y devuelve el resultado. */
export function saveSettings(patch: Partial<RuntimeSettings>): RuntimeSettings {
  const current = getSettings();
  const next: RuntimeSettings = { ...current };
  for (const k of KEYS) {
    if (k in patch) {
      const v = patch[k];
      if (v === undefined || v === null || v === "") delete next[k];
      else (next as Record<string, unknown>)[k] = v;
    }
  }
  writeFileAtomic(FILE, JSON.stringify(next, null, 2));
  cache = next;
  try {
    cacheMtimeMs = fs.statSync(FILE).mtimeMs;
  } catch {
    cacheMtimeMs = -1;
  }
  return next;
}
