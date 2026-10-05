/**
 * Estado ÚNICO de un precio (principio 1 del plan maestro): todo precio declara
 * qué se puede afirmar de él, y nunca se comparan estados distintos en un mismo
 * ranking o mapa de calor.
 *
 *   reference  precio de mercado de una fuente de referencia (ITA Matrix, Google
 *              Flights). Es la vara contra la que se juzga el vendible: se muestra
 *              siempre, con su fuente; no se vende desde acá.
 *   candidate  viene de una fuente vendible pero todavía no se verificó.
 *   sellable   verificado con una fuente vendible; tiene `verifiedAt`.
 *   stale      se intentó re-cotizar y ya no existe o venció.
 *
 * Se DERIVA de lo que ya existe (`provenance` de los vuelos, `status` de los
 * ítems de cotización, `confidence` de las celdas): no hay un segundo dato que
 * mantener sincronizado.
 */

import type { PriceProvenance } from "./provenance";

export type PriceState = "reference" | "candidate" | "sellable" | "stale";

export const PRICE_STATE_LABEL: Record<PriceState, string> = {
  reference: "referencia",
  candidate: "sin verificar",
  sellable: "vendible",
  stale: "vencido",
};

type ProvenanceLike = Pick<PriceProvenance, "kind" | "confidence"> &
  Partial<Pick<PriceProvenance, "verification" | "fetchedAt">>;

/** Estado de un precio a partir de su procedencia. */
export function priceStateOf(p: ProvenanceLike | null | undefined): PriceState {
  if (!p) return "candidate";
  const v = p.verification?.status;
  if (v === "gone") return "stale";
  if (p.kind === "reference") return "reference";
  if (v === "confirmed" || v === "changed" || p.confidence === "confirmed") return "sellable";
  return "candidate";
}

/**
 * Cuándo se verificó el precio (ISO), o null si no es vendible. Una verificación
 * explícita manda; si no, vale el momento en que la fuente vendible lo devolvió.
 */
export function verifiedAtOf(p: ProvenanceLike | null | undefined): string | null {
  if (priceStateOf(p) !== "sellable") return null;
  return p?.verification?.at ?? p?.fetchedAt ?? null;
}

/** Estado a partir del `status` de un ítem de cotización (`quote/v2`). */
export function priceStateFromQuoteStatus(
  status: "confirmed" | "estimated" | "reference" | "stale",
): PriceState {
  switch (status) {
    case "confirmed":
      return "sellable";
    case "estimated":
      return "candidate";
    case "reference":
      return "reference";
    case "stale":
      return "stale";
  }
}

/**
 * ¿Se pueden comparar estos precios entre sí (mismo ranking / mismo mapa de calor)?
 * Solo si todos están en el mismo estado. Los vencidos nunca se comparan.
 */
export function areComparable(states: readonly PriceState[]): boolean {
  if (states.length === 0) return true;
  if (states.includes("stale")) return false;
  return states.every((s) => s === states[0]);
}
