/**
 * "Lo último mostrado" (ajuste 1 de la eval de modelos): los itinerarios que la vendedora
 * vio en los turnos recientes, con el precio VIGENTE (total y por persona) y su fuente.
 *
 * En la eval, el único precio "inventado" de Haiku fue un monto de un turno anterior que
 * ya no estaba en los resultados del turno: la guarda lo frenaba. Con esto el modelo lo
 * tiene en el estado serializado y la guarda lo acepta si lo cita con el id (ver
 * `checkNumbers`). Si una re-verificación cambió el precio, vale el nuevo.
 *
 * PURO.
 */

import { summaryOf } from "./draft";
import { perPerson, rowPax } from "./pricing";
import { findRow, type QuoteSearchState, type ShownItem } from "./state";

/** Ítems de lo último mostrado que viajan al modelo en cada turno. */
export const SHOWN_IN_PROMPT = 10;

/**
 * El precio vigente de un id: el de la última re-verificación posterior a la búsqueda
 * de la fila ("changed" → el nuevo; "gone" → sin precio); si no hubo, el del dataset.
 */
export function currentPrice(state: QuoteSearchState, id: string): { totalUsd: number | null; verified?: ShownItem["verified"] } | null {
  const row = findRow(state, id);
  if (!row) return null;
  const rowAt = state.searches.findIndex((s) => s.id === row.searchId);
  for (let i = state.searches.length - 1; i > rowAt; i--) {
    const s = state.searches[i];
    if (s.tool !== "verify_price" || s.summary?.itineraryId !== id) continue;
    const o = (s.summary?.outcome ?? {}) as { status?: string; currentUsd?: unknown };
    const now = typeof o.currentUsd === "number" ? o.currentUsd : null;
    if (o.status === "changed" && now !== null) return { totalUsd: now, verified: "changed" };
    if (o.status === "confirmed") return { totalUsd: now ?? row.priceUsd, verified: "confirmed" };
    if (o.status === "gone") return { totalUsd: null };
  }
  return { totalUsd: row.priceUsd };
}

/** Los ítems de esos ids (en ese orden), con el precio vigente. Los ids que ya no están se saltean. */
export function shownItemsFor(state: QuoteSearchState, ids: string[], at: string, fallbackPax: number): ShownItem[] {
  const out: ShownItem[] = [];
  for (const id of [...new Set(ids)]) {
    const row = findRow(state, id);
    const price = currentPrice(state, id);
    if (!row || !price) continue;
    const pax = rowPax(state, row, fallbackPax);
    out.push({
      id,
      label: summaryOf(row),
      totalUsd: price.totalUsd,
      perPersonUsd: price.totalUsd === null ? null : perPerson(price.totalUsd, pax),
      pax,
      source: row.source,
      searchId: row.searchId,
      at,
      ...(price.verified ? { verified: price.verified } : {}),
    });
  }
  return out;
}

/** Lo ya mostrado con los precios al día (una re-verificación posterior lo actualiza). */
export function refreshShown(state: QuoteSearchState, fallbackPax: number): ShownItem[] {
  return (state.shown ?? []).map((x) => {
    const [fresh] = shownItemsFor(state, [x.id], x.at, fallbackPax);
    return fresh ?? x;
  });
}

/** Lo que va al modelo en el estado serializado (sin `at`: no le sirve). */
export function shownForPrompt(state: QuoteSearchState, fallbackPax: number) {
  return refreshShown(state, fallbackPax)
    .slice(0, SHOWN_IN_PROMPT)
    .map(({ at: _at, ...x }) => x);
}
