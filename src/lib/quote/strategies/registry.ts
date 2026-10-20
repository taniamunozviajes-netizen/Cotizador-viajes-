/**
 * Registro de estrategias del research (Fase F4).
 *
 * Cada palanca declara su propio costo en LLAMADAS (fix H4: antes todas costaban
 * 8, plano, aunque un pos-sweep reusa el barrido y una ampliación de ventana
 * multiplica las combinaciones). El director pide `estimateCost` y el presupuesto
 * corta con un número real.
 *
 * Base de costo: MONTH_TOP_K (8) verificaciones reservables por movida en modo mes.
 */

import { MONTH_TOP_K } from "@/lib/flights/monthDiscovery";
import type { PreferenceProfile } from "@/lib/scoring/types";
import type { QuoteIntent } from "../session";
import type { StrategyContext, StrategyDescriptor, StrategyId, StrategyPlan } from "./types";

/** Verificaciones reservables de una movida "normal" (una ventana × noches). */
const BASE_CALLS = MONTH_TOP_K;

/** Sub-intención de un solo destino a partir del objetivo global. */
function subIntent(
  intent: QuoteIntent,
  origins: string[],
  destination: string,
  extra?: Partial<QuoteIntent>,
): QuoteIntent {
  return {
    route: { origins, destinations: [destination] },
    dateWindow: intent.dateWindow,
    nightsRange: intent.nightsRange,
    passengers: intent.passengers,
    preferences: intent.preferences,
    ...extra,
  };
}

/** Vecinos de los orígenes del contexto (sin repetir, sin los propios orígenes). */
function altOriginsOf(ctx: StrategyContext): string[] {
  const own = new Set(ctx.origins.map((o) => o.toUpperCase()));
  return Array.from(
    new Set(ctx.origins.flatMap((o) => ctx.neighbors[o.toUpperCase()] ?? [])),
  ).filter((a) => !own.has(a.toUpperCase()));
}

/** Overrides de widen-dates: +14 días de ventana, ±noches. */
function widenedOverrides(intent: QuoteIntent): Partial<QuoteIntent> | null {
  const dw = intent.dateWindow;
  const nr = intent.nightsRange;
  if (!dw || !nr) return null;
  return {
    dateWindow: { start: dw.start, windowDays: Math.min(60, (dw.windowDays ?? 30) + 14) },
    nightsRange: { min: Math.max(1, nr.min - 1), max: nr.max + 2 },
  };
}

/** ¿El pedido trae filtros BLANDOS que se puedan aflojar? */
function hasSoftConstraints(intent: QuoteIntent): boolean {
  const k = intent.preferences?.constraints;
  return Boolean(k && (k.noOvernight || k.noSelfTransfer || typeof k.maxLayoverHours === "number"));
}

/** Mercado alternativo elegible (el primero que no sea el de la agencia). */
function altMarketOf(ctx: StrategyContext): string | undefined {
  return (ctx.altMarkets ?? []).find((m) => m.toUpperCase() !== ctx.agencyMarket.toUpperCase());
}

export const baselineStrategy: StrategyDescriptor = {
  id: "baseline",
  label: "Baseline",
  providerKey: "ignav",
  order: 1,
  applies: (ctx) => ctx.origins.length > 0 && Boolean(ctx.intent.dateWindow?.start),
  estimateCost: () => BASE_CALLS,
  plan: (ctx) => ({
    intent: subIntent(ctx.intent, ctx.origins, ctx.destination),
    market: ctx.agencyMarket,
    note: `Baseline ${ctx.destination}: todos los proveedores, ventana×noches`,
  }),
};

/**
 * pos-sweep: mismo pedido, otro punto de venta. Reusa el barrido de referencia ya
 * hecho, así que solo re-verifica la mitad superior del top-K.
 */
export const posSweepStrategy: StrategyDescriptor = {
  id: "pos-sweep",
  label: "Otro punto de venta",
  providerKey: "ignav",
  order: 2,
  applies: (ctx) => Boolean(altMarketOf(ctx)),
  estimateCost: () => Math.ceil(BASE_CALLS / 2),
  plan: (ctx) => {
    const market = altMarketOf(ctx) ?? ctx.agencyMarket;
    return {
      intent: subIntent(ctx.intent, ctx.origins, ctx.destination),
      market,
      note: `POS ${market} ${ctx.destination}: otro punto de venta`,
    };
  },
};

/**
 * widen-dates: amplía ventana y rango de noches. Más combinaciones ⇒ el top-K de
 * verificación crece proporcional a cuánto se ensanchó la ventana.
 */
export const widenDatesStrategy: StrategyDescriptor = {
  id: "widen-dates",
  label: "Ampliar fechas",
  providerKey: "ignav",
  order: 3,
  applies: (ctx) => widenedOverrides(ctx.intent) !== null,
  estimateCost: (ctx) => {
    const dw = ctx.intent.dateWindow;
    const before = dw?.windowDays ?? 30;
    const after = Math.min(60, before + 14);
    return Math.ceil(BASE_CALLS * (after / Math.max(1, before)));
  },
  plan: (ctx) => {
    const ov = widenedOverrides(ctx.intent);
    const nr = ov?.nightsRange;
    return {
      intent: subIntent(ctx.intent, ctx.origins, ctx.destination, ov ?? undefined),
      market: ctx.agencyMarket,
      note: `Ampliar fechas ${ctx.destination}: +14 días ventana, noches ${nr?.min}-${nr?.max}`,
    };
  },
};

/** alt-airports: suma orígenes vecinos. Cada origen extra es otro fan-out completo. */
export const altAirportsStrategy: StrategyDescriptor = {
  id: "alt-airports",
  label: "Aeropuertos alternativos",
  providerKey: "ignav",
  order: 4,
  applies: (ctx) => altOriginsOf(ctx).length > 0,
  estimateCost: (ctx) => {
    const total = ctx.origins.length + altOriginsOf(ctx).length;
    return Math.ceil(BASE_CALLS * (total / Math.max(1, ctx.origins.length)));
  },
  plan: (ctx) => {
    const alts = altOriginsOf(ctx);
    const combined = Array.from(new Set([...ctx.origins.map((o) => o.toUpperCase()), ...alts]));
    return {
      intent: subIntent(ctx.intent, combined, ctx.destination),
      market: ctx.agencyMarket,
      note: `Aeropuertos alternativos ${ctx.destination}: ${alts.join("/")}`,
    };
  },
};

/**
 * relax-filters: afloja los BLANDOS (nocturno / autoconexión / escala larga) y
 * mantiene los DUROS (presupuesto, escalas). Mismo fan-out que baseline: no crece
 * el espacio de búsqueda, solo entran más resultados del mismo barrido.
 */
export const relaxFiltersStrategy: StrategyDescriptor = {
  id: "relax-filters",
  label: "Aflojar filtros blandos",
  providerKey: "ignav",
  order: 5,
  applies: (ctx) => Boolean(ctx.intent.preferences) && hasSoftConstraints(ctx.intent),
  estimateCost: () => BASE_CALLS,
  plan: (ctx) => {
    const k = ctx.intent.preferences?.constraints;
    const relaxed: PreferenceProfile = {
      weights: ctx.intent.preferences!.weights,
      constraints: {
        budgetUsdMax: k?.budgetUsdMax ?? null,
        budgetPer: k?.budgetPer,
        maxStops: k?.maxStops ?? null,
        // blandos removidos
      },
    };
    return {
      intent: subIntent(ctx.intent, ctx.origins, ctx.destination, { preferences: relaxed }),
      market: ctx.agencyMarket,
      note: `Aflojar filtros blandos ${ctx.destination} (mantiene presupuesto/escalas)`,
    };
  },
};

/**
 * multi-market: re-pricea el CAMPEÓN en otro mercado (F5). No es un barrido: son
 * unas pocas verificaciones puntuales sobre el itinerario que ya ganó.
 */
export const multiMarketStrategy: StrategyDescriptor = {
  id: "multi-market",
  label: "Otro mercado sobre el campeón",
  providerKey: "ignav",
  order: 6,
  applies: (ctx) => Boolean(altMarketOf(ctx)),
  estimateCost: () => 2,
  plan: (ctx) => {
    const market = altMarketOf(ctx) ?? ctx.agencyMarket;
    return {
      intent: subIntent(ctx.intent, ctx.origins, ctx.destination),
      market,
      note: `Mercado ${market} ${ctx.destination}: re-pricear el campeón`,
    };
  },
};

/** Todas las estrategias, en orden de ladder. */
export const STRATEGIES: readonly StrategyDescriptor[] = [
  baselineStrategy,
  posSweepStrategy,
  widenDatesStrategy,
  altAirportsStrategy,
  relaxFiltersStrategy,
  multiMarketStrategy,
].sort((a, b) => a.order - b.order);

export function strategyById(id: StrategyId): StrategyDescriptor | undefined {
  return STRATEGIES.find((s) => s.id === id);
}

/** Las estrategias que aplican al contexto, en orden de ladder. */
export function applicableStrategies(ctx: StrategyContext): StrategyDescriptor[] {
  return STRATEGIES.filter((s) => s.applies(ctx));
}

export type { StrategyContext, StrategyDescriptor, StrategyPlan };
