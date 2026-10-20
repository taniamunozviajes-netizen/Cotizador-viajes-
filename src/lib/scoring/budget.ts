/**
 * Presupuesto total vs por persona (H9 de la auditoría del copiloto).
 *
 * Lo verificado: el motor compara `budgetUsdMax` contra `priceUsd` del candidato, y
 * el precio de un vuelo es el TOTAL de los pasajeros que pagan (el ítem de la
 * cotización lo divide por `pricedPax` para mostrar el por persona). Por eso
 * "hasta USD 1500 por persona" para 2 adultos guardado como 1500 filtraba todo lo
 * que costara más de US$ 750 por cabeza.
 *
 * `budgetPer` dice cómo leer el número; ausente = "total" (lo de siempre). Antes de
 * scorear, el presupuesto por persona se pasa a total con los pasajeros que pagan.
 * PURO.
 */

import type { Constraints, PreferenceProfile } from "./types";

export interface PaxLike {
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap?: number;
}

/** Pasajeros que pagan asiento (los bebés en brazos no cuentan). Mínimo 1. */
export function payingPaxOf(pax: PaxLike | null | undefined): number {
  if (!pax) return 1;
  return Math.max(1, (pax.adults ?? 0) + (pax.children ?? 0) + (pax.infantsInSeat ?? 0));
}

/** Presupuesto TOTAL en USD (lo que se compara contra el precio del vuelo), o null. */
export function totalBudgetUsd(k: Constraints | null | undefined, payingPax: number): number | null {
  if (typeof k?.budgetUsdMax !== "number") return null;
  return k.budgetPer === "person" ? k.budgetUsdMax * Math.max(1, payingPax) : k.budgetUsdMax;
}

/** Restricciones con el presupuesto ya llevado a total (budgetPer = "total"). */
export function totalBudgetConstraints(k: Constraints | undefined, payingPax: number): Constraints | undefined {
  if (!k || k.budgetPer !== "person" || typeof k.budgetUsdMax !== "number") return k;
  return { ...k, budgetUsdMax: totalBudgetUsd(k, payingPax), budgetPer: "total" };
}

/** Perfil con el presupuesto llevado a total, listo para `score()`. */
export function totalBudgetProfile<P extends PreferenceProfile>(p: P, payingPax: number): P {
  const constraints = totalBudgetConstraints(p.constraints, payingPax);
  return constraints === p.constraints ? p : { ...p, constraints };
}

/** Texto del presupuesto para chips y el hilo: "≤ US$ 1.500 por persona". */
export function budgetLabel(k: Constraints | null | undefined): string | null {
  if (typeof k?.budgetUsdMax !== "number") return null;
  return `≤ US$ ${k.budgetUsdMax.toLocaleString("es-AR")}${k.budgetPer === "person" ? " por persona" : ""}`;
}
