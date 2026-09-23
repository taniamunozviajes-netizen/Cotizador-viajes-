/**
 * Strategy Framework (Fase F4) — contrato de las palancas del research.
 *
 * Hasta acá el ladder del director tenía las palancas HARDCODEADAS, con un costo
 * plano de 8 llamadas para todas (fix H4: una palanca que solo cambia el POS no
 * cuesta lo mismo que una que amplía la ventana de fechas). Una estrategia ahora
 * declara: si aplica, cuánto sale, y qué pedido arma. El director solo orquesta.
 *
 * La otra mitad del contrato es el OUTCOME: lo que la IA ve para elegir la próxima
 * palanca. Nunca precios crudos — solo magnitud relativa.
 */

import type { QuoteIntent } from "../session";

export type StrategyId =
  | "baseline"
  | "pos-sweep"
  | "widen-dates"
  | "alt-airports"
  | "relax-filters"
  | "multi-market";

/** Lo que una estrategia necesita saber para decidir si aplica y qué pedir. */
export interface StrategyContext {
  intent: QuoteIntent;
  origins: string[];
  destination: string;
  /** Punto de venta base de la agencia. */
  agencyMarket: string;
  /** Vecinos por aeropuerto de origen (EZE↔AEP, ...). */
  neighbors: Record<string, string[]>;
  /** Mercados alternativos habilitados para pos-sweep / multi-market. */
  altMarkets?: string[];
}

/** El sub-pedido que arma una estrategia para un destino. */
export interface StrategyPlan {
  intent: QuoteIntent;
  market: string;
  note: string;
}

/**
 * Una palanca del ladder. `estimateCost` devuelve LLAMADAS al proveedor reservable
 * (no USD): el presupuesto ya sabe convertir llamadas → plata por proveedor.
 */
export interface StrategyDescriptor {
  id: StrategyId;
  label: string;
  /** Clave de presupuesto (hoy "ignav" para todas). */
  providerKey: string;
  /** Orden en el ladder determinista (menor primero). */
  order: number;
  applies(ctx: StrategyContext): boolean;
  estimateCost(ctx: StrategyContext): number;
  plan(ctx: StrategyContext): StrategyPlan;
}

/** Cuánto movió la aguja una palanca. Categorías, no números. */
export type OutcomeMagnitude = "none" | "slight" | "notable" | "large";

/**
 * Resumen de una palanca ya corrida, para que la IA elija la próxima.
 *
 * `magnitude` es RELATIVA a propósito: la IA no ve precios crudos. Si viera la
 * tarifa podría "opinar" sobre el precio, y el precio es 100% determinista (sale
 * del engine). Lo único que necesita para decidir es si la palanca movió la aguja
 * y cuánto, en categorías.
 */
export interface StrategyOutcome {
  strategy: StrategyId;
  note: string;
  /** Itinerarios confirmados que aportó (conteo, no precios). */
  foundConfirmed: number;
  improved: boolean;
  magnitude: OutcomeMagnitude;
}

/**
 * Clasifica la mejora de precio en una categoría. `none` si no mejoró o falta el
 * dato; después por fracción de mejora: <3% slight, <10% notable, >=10% large.
 */
export function classifyMagnitude(prevUsd: number | null, curUsd: number | null): OutcomeMagnitude {
  if (prevUsd == null || curUsd == null || !(prevUsd > 0)) return "none";
  if (curUsd >= prevUsd) return "none";
  const gain = (prevUsd - curUsd) / prevUsd;
  if (gain < 0.03) return "slight";
  if (gain < 0.1) return "notable";
  return "large";
}
