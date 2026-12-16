/**
 * Configuración central de la app, leída desde variables de entorno.
 *
 * Todo lo sensible (API keys) vive SOLO en el server. Este módulo se importa
 * únicamente desde Route Handlers / código de servidor, nunca desde componentes
 * cliente.
 */

import { getSettings } from "./settings";

export type IgnavEnv = "sandbox" | "production";

function str(name: string, fallback = ""): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

function bool(name: string, fallback = false): boolean {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return v.toLowerCase() === "true" || v === "1";
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Configuración de la integración de vuelos (Ignav). */
export function ignavConfig() {
  const env = (str("IGNAV_ENV", "sandbox") as IgnavEnv) === "production"
    ? "production"
    : "sandbox";

  // Ignav usa un único host REST (https://ignav.com/api). El entorno
  // sandbox/producción lo determina la API key, no la URL. Igual dejamos las
  // dos variables por si en el futuro habilitan hosts separados.
  const baseUrl =
    env === "production"
      ? str("IGNAV_BASE_URL_PRODUCTION", "https://ignav.com/api")
      : str("IGNAV_BASE_URL_SANDBOX", "https://ignav.com/api");

  return {
    env,
    baseUrl,
    apiKey: str("IGNAV_API_KEY"),
    useMock: bool("IGNAV_USE_MOCK", false),
  };
}

/**
 * Configuración de itamx (ITA Matrix) — fuente de PRECIO DE REFERENCIA de vuelos
 * (mismo dato que Google Flights). No es reservable. itamx es una herramienta
 * Python que corremos como sidecar HTTP local; el server le pega por HTTP.
 */
export function itamxConfig() {
  return {
    // URL del sidecar de itamx (modo HTTP). Ej. http://127.0.0.1:8790
    baseUrl: str("ITAMX_BASE_URL", "http://127.0.0.1:8790"),
    // Ciudad de venta (punto de venta / POS) para ITA Matrix, código IATA de
    // ciudad. Cambia la REGIÓN de tarifas (ej. "NYC" = tarifas de USA, suelen ser
    // más baratas que las locales). Vacío = default de itamx. Override del panel.
    salesCity: getSettings().itamxSalesCity ?? str("ITAMX_SALES_CITY"),
    useMock: bool("ITAMX_USE_MOCK", false),
  };
}

/**
 * Configuración de gflights (Google Flights, API INTERNA) — fuente de PRECIO DE
 * REFERENCIA de vuelos (mismo dato que Google Flights). No es reservable, gratis.
 * Pega contra un sidecar HTTP local que envuelve `fli` (mismo patrón que itamx).
 */
export function gflightsConfig() {
  return {
    // URL del sidecar de gflights (modo HTTP). Ej. http://127.0.0.1:8791
    baseUrl: str("GFLIGHTS_BASE_URL", "http://127.0.0.1:8791"),
    useMock: bool("GFLIGHTS_USE_MOCK", false),
  };
}

/**
 * Configuración de Apify (Google Flights scraper) — otra fuente de PRECIO DE
 * REFERENCIA de vuelos. No es reservable. Scraping pago (~$1/1k). Queda como
 * FALLBACK del proveedor `gflights` (API interna) cuando este está bloqueado.
 */
export function apifyConfig() {
  return {
    token: str("APIFY_TOKEN"),
    // Actor a usar. Default: el más barato verificado ($1/1k).
    actor: str("APIFY_GFLIGHTS_ACTOR", "memo23/google-flights-scraper"),
    useMock: bool("APIFY_USE_MOCK", false),
  };
}

/**
 * Lista de proveedores de vuelos habilitados, en orden. "ignav" es la única
 * fuente reservable y siempre está presente (aunque no se liste). Ej:
 * FLIGHTS_PROVIDERS="ignav,itamx,apify-gflights".
 */
/**
 * Configuración de SearchApi.io (Google Flights API, SIN muro anti-bot) — fuente
 * de PRECIO DE REFERENCIA de Google Flights. Fallback pago del híbrido (Opción C):
 * se usa cuando el primario (fli/fast-flights) viene vacío por el muro. No
 * reservable. Ver PLAN-PISO-PRE-IA-v2.md (Tanda 2).
 */
export function searchApiConfig() {
  return {
    key: str("SEARCHAPI_KEY"),
    baseUrl: str("SEARCHAPI_BASE_URL", "https://www.searchapi.io/api/v1/search"),
    useMock: bool("SEARCHAPI_USE_MOCK", false),
  };
}

/**
 * Configuración de Skiplagged (F8a) — precio de REFERENCIA, gratis y sin auth.
 *
 * Lo que se usa son sus TARIFAS NORMALES (una opinión de precio más) y su
 * calendario `flex.php`. Hidden-city quedó descartado por decisión de negocio:
 * las aerolíneas lo prohíben y una agencia con acuerdos se expone a perderlos.
 */
export function skiplaggedConfig() {
  return {
    baseUrl: str("SKIPLAGGED_BASE_URL", "https://skiplagged.com/api"),
    useMock: bool("SKIPLAGGED_USE_MOCK", false),
    timeoutMs: num("SKIPLAGGED_TIMEOUT_MS", 20_000),
  };
}

/**
 * Configuración de Travelpayouts / Aviasales (calendario de precios, gratis) —
 * 2ª fuente de "forma del mes" (no live; el precio exacto se confirma en el
 * click). Cacheable 7 días. Ver PLAN-PISO-PRE-IA-v2.md (Tanda 2).
 */
export function travelpayoutsConfig() {
  return {
    token: str("TRAVELPAYOUTS_TOKEN"),
    baseUrl: str("TRAVELPAYOUTS_BASE_URL", "https://api.travelpayouts.com"),
    useMock: bool("TRAVELPAYOUTS_USE_MOCK", false),
  };
}

/**
 * Configuración de Kiwi.com vía servidor MCP público (`https://mcp.kiwi.com`) —
 * fuente de PRECIO DE REFERENCIA, gratis y sin API key. Usa la tool `search-flight`
 * sobre MCP Streamable HTTP.
 */
export function kiwiConfig() {
  return {
    mcpUrl: str("KIWI_MCP_URL", "https://mcp.kiwi.com"),
    useMock: bool("KIWI_USE_MOCK", false),
    timeoutMs: num("KIWI_TIMEOUT_MS", 30_000),
    locale: str("KIWI_LOCALE", "es"),
  };
}

/**
 * Default consolidado (Fase 0): 1 fuente RESERVABLE (`ignav`) + 2 de REFERENCIA
 * (`searchapi` = Google Flights sin muro anti-bot, confiable; `itamx` = tarifas
 * reales de ITA Matrix). Se parquearon del default `gflights` (fli walled),
 * `apify-gflights` (scraping pago) y `travelpayouts` (calendario) — siguen
 * REGISTRADOS en `providers/registry.ts` y se pueden reactivar por env o panel,
 * pero no corren por defecto para no reintroducir latencia/costo invisibles.
 */
const DEFAULT_FLIGHTS_PROVIDERS = "itamx,gflights,travelpayouts,liteapi,skiplagged,kiwi";

/**
 * Lista de proveedores de vuelos habilitados, en orden.
 *
 * PRECEDENCIA (footgun conocido — documentado a propósito): el override del panel
 * en `.runtime-settings.json` (`flightsProviders`) PISA a `FLIGHTS_PROVIDERS` del
 * env, que a su vez pisa al default de código (`DEFAULT_FLIGHTS_PROVIDERS`). Es
 * decir: si el panel guardó una lista, el `.env` se ignora por completo para este
 * campo. Ante lentitud/comportamiento raro en dev, revisar PRIMERO
 * `.runtime-settings.json` (gitignoreado): puede tener proveedores lentos activos
 * que el `.env` "apagado" no alcanza a desactivar.
 *
 * `ignav` (reservable) SIEMPRE está presente aunque no se liste.
 */
/**
 * Fuentes que pueden armar la grilla de EXPLORACIÓN de fechas (mes × noches):
 *  - "gflights"   Google Flights (rápido, total del grupo; se bloquea en ráfagas).
 *  - "itamx"      ITA Matrix por consulta directa (~50 s el mes). NO coincide con la
 *                 web: fuera de su sitio ITA devuelve un resultado recortado (~21
 *                 soluciones) y da 10-50 % más caro. Medido 2026-10-05.
 *  - "travelpayouts" Travelpayouts / Aviasales (gratis, cache 7d).
 *  - "ignav-net"  Ignav, una búsqueda por celda, al precio NETO (sin margen). Pago.
 * Skiplagged queda fuera hasta decidir cómo consultarlo (bloqueado desde el server).
 */
export const EXPLORATION_SOURCE_IDS = ["gflights", "itamx", "travelpayouts", "ignav-net"] as const;
export type ExplorationSourceId = (typeof EXPLORATION_SOURCE_IDS)[number];
const DEFAULT_EXPLORATION_SOURCES = "itamx,gflights,travelpayouts";

/**
 * Orden de preferencia de las fuentes de exploración: panel → env
 * `EXPLORATION_SOURCES` → default. La grilla usa la primera que traiga precios;
 * una fuente apagada en `FLIGHTS_PROVIDERS` se saltea. Lista vacía/ inválida = default.
 */
export function explorationSources(): ExplorationSourceId[] {
  const fromSettings = getSettings().explorationSources;
  const raw =
    fromSettings && fromSettings.length
      ? fromSettings
      : str("EXPLORATION_SOURCES", DEFAULT_EXPLORATION_SOURCES).split(",");
  const known = new Set<string>(EXPLORATION_SOURCE_IDS);
  const ids = [...new Set(raw.map((s) => s.trim().toLowerCase()).filter((s) => known.has(s)))];
  return (ids.length ? ids : DEFAULT_EXPLORATION_SOURCES.split(",")) as ExplorationSourceId[];
}

export function flightsProviders(): string[] {
  const fromSettings = getSettings().flightsProviders;
  const ids = (
    fromSettings && fromSettings.length
      ? fromSettings
      : str("FLIGHTS_PROVIDERS", DEFAULT_FLIGHTS_PROVIDERS).split(",")
  )
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  // Ignav no se fuerza: se priorizan vuelos calidad-precio (ITA Matrix, Google Flights)
  // Sin duplicados, preservando orden.
  return [...new Set(ids)];
}

/** Configuración de la integración de hoteles (LiteAPI / Nuitée). */
export function liteApiConfig() {
  return {
    baseUrl: str("LITEAPI_BASE_URL", "https://api.liteapi.travel/v3.0"),
    privateKey: str("LITEAPI_PRIVATE_KEY"),
    useMock: bool("LITEAPI_USE_MOCK", false),
  };
}

/**
 * Configuración del sidecar de OLA Mayorista (hoteles + aéreos, solo búsqueda).
 * Aplica un markup fijo en USD sobre el neto agencia de OLA (default: 250 USD,
 * rango definido por negocio 200–300 USD) en lugar del PVP sugerido (+16,3 %).
 */
export function olaConfig() {
  const s = getSettings();
  return {
    baseUrl: str("OLA_SIDECAR_URL", "http://127.0.0.1:8792"),
    portalUrl: str("OLA_PORTAL_URL", "https://www.ola.com.ar"),
    useMock: bool("OLA_USE_MOCK", false),
    markupFixedUsd: s.olaMarkupFixedUsd ?? num("OLA_MARKUP_FIXED_USD", 250),
    timeoutMs: num("OLA_TIMEOUT_MS", 75_000),
  };
}

const DEFAULT_HOTELS_PROVIDERS = "liteapi";

/**
 * Lista de proveedores de hoteles habilitados, en orden (default: `liteapi`;
 * opt-in: `HOTELS_PROVIDERS=liteapi,ola` o desde `.runtime-settings.json`).
 */
export function hotelsProviders(): string[] {
  const fromSettings = getSettings().hotelsProviders;
  const ids = (
    fromSettings && fromSettings.length
      ? fromSettings
      : str("HOTELS_PROVIDERS", DEFAULT_HOTELS_PROVIDERS).split(",")
  )
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return ids.length ? [...new Set(ids)] : ["liteapi"];
}

/**
 * Configuración de vuelos de LiteAPI — fuente RESERVABLE (además de Ignav).
 * Reusa la misma key/base URL que hoteles (misma cuenta). Endpoint:
 * POST {baseUrl}/flights/rates con `legs`. Requiere el acceso a Flights
 * habilitado en la cuenta. Mock propio (default: el de hoteles).
 */
export function liteApiFlightsConfig() {
  const base = liteApiConfig();
  return {
    baseUrl: base.baseUrl,
    privateKey: base.privateKey,
    // Cuántas journeys mapear como máximo (la API devuelve cientos).
    maxResults: num("LITEAPI_FLIGHTS_MAX_RESULTS", 30),
    useMock: bool("LITEAPI_FLIGHTS_USE_MOCK", base.useMock),
  };
}

/**
 * Configuración de FX (tasas a USD). Fuente HÍBRIDA: panel
 * (`.runtime-settings.json`) → env `FX_RATES_USD` (JSON `{"ARS":0.00083,...}`,
 * USD por unidad) → default incorporado en `pricing/fx.ts`. `asOf` es la fecha de
 * las tasas (ISO); vacío = ahora. La agencia controla el número; la IA nunca convierte.
 */
export function fxConfig(): { ratesUsd: Record<string, number>; asOf: string } {
  const s = getSettings();
  let ratesUsd: Record<string, number> = {};
  if (s.fxRatesUsd && typeof s.fxRatesUsd === "object") {
    ratesUsd = s.fxRatesUsd;
  } else {
    const raw = str("FX_RATES_USD");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") ratesUsd = parsed as Record<string, number>;
      } catch {
        // JSON inválido en el env → se ignora, cae al default de fx.ts.
      }
    }
  }
  return { ratesUsd, asOf: s.fxAsOf ?? str("FX_RATES_AS_OF") };
}

/**
 * Configuración del scoring: pesos por defecto (parciales) + cap premium. Fuente:
 * panel (`.runtime-settings.json`) → env (`SCORING_WEIGHTS` JSON, `SCORING_PREMIUM_UPLIFT`)
 * → default de `scoring/weights.ts`. Los pesos son DATOS; la IA puede proponerlos por
 * búsqueda, pero el default vive acá. El motor de scoring es siempre determinista.
 */
export function scoringConfig(): { weights: Record<string, number>; premiumUplift?: number } {
  const s = getSettings();
  let weights: Record<string, number> = {};
  if (s.scoringWeights && typeof s.scoringWeights === "object") {
    weights = s.scoringWeights;
  } else {
    const raw = str("SCORING_WEIGHTS");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") weights = parsed as Record<string, number>;
      } catch {
        // JSON inválido en el env → se ignora, cae al default de weights.ts.
      }
    }
  }
  const upliftEnv = str("SCORING_PREMIUM_UPLIFT");
  const premiumUplift =
    s.scoringPremiumUplift ?? (upliftEnv ? Number(upliftEnv) : undefined);
  return {
    weights,
    premiumUplift:
      typeof premiumUplift === "number" && Number.isFinite(premiumUplift)
        ? premiumUplift
        : undefined,
  };
}

/**
 * Configuración del LLM (OpenRouter + Kimi K2) para la capa de IA que EXPLICA
 * (Fase F2). La key vive solo en el server. `useMock` (o falta de key) hace que la
 * explicación caiga al fallback determinista. La IA nunca es fuente de precio.
 */
export function openRouterConfig() {
  return {
    apiKey: str("OPENROUTER_API_KEY"),
    model: str("OPENROUTER_MODEL", "moonshotai/kimi-k2"),
    baseUrl: str("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1/chat/completions"),
    useMock: bool("OPENROUTER_USE_MOCK", false),
  };
}

/**
 * Copiloto agente (Fase 3). `COPILOT_AGENT=1` prende el endpoint con tool calling;
 * apagado (default) queda el router viejo. El tope por pedido sale del panel → env → US$ 0,50.
 */
export function copilotConfig() {
  const s = getSettings();
  return {
    agentEnabled: str("COPILOT_AGENT") === "1",
    budgetUsd: s.copilotBudgetUsd ?? num("COPILOT_BUDGET_USD", 0.5),
    /** Iniciativa "ahorro cercano": desde cuántos US$ vale la pena avisar. */
    savingsThresholdUsd: s.copilotSavingsUsd ?? num("COPILOT_SAVINGS_USD", 30),
    /** Un precio más viejo que esto se re-verifica antes de cerrar la cotización. */
    priceTtlHours: s.copilotPriceTtlHours ?? num("COPILOT_PRICE_TTL_HOURS", 6),
  };
}

/** Configuración de negocio de la agencia. Override del panel → env → default. */
export function agencyConfig() {
  const s = getSettings();
  const ttlMinutes = s.cacheTtlMinutes ?? num("CACHE_TTL_MINUTES", 20);
  return {
    defaultMarkupPercent: s.markupDefaultPercent ?? num("MARKUP_DEFAULT_PERCENT", 15),
    // Markup por defecto sobre la tarifa neta del VUELO (proveedor reservable).
    // Solo se aplica a fuentes reservables (Ignav); las fuentes de referencia
    // (itamx/Apify) muestran el precio de mercado sin markup.
    defaultFlightMarkupPercent: s.flightMarkupPercent ?? num("MARKUP_FLIGHTS_PERCENT", 15),
    // Ignav no acepta parámetro de moneda: la moneda la determina el market
    // (punto de venta). Como la agencia cotiza en USD, el market por defecto es
    // "US" (devuelve tarifas en USD de forma consistente).
    defaultMarket: s.defaultMarket ?? str("DEFAULT_MARKET", "US"),
    defaultCurrency: s.defaultCurrency ?? str("DEFAULT_CURRENCY", "USD"),
    cacheTtlMs: ttlMinutes * 60 * 1000,
  };
}
