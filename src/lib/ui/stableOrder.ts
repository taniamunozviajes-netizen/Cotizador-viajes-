/**
 * Orden estable de una lista que se actualiza sola (resultados que llegan por
 * streaming, precios de referencia que se suman después). PURO.
 *
 * Regla: mientras el vendedor tiene el puntero o el foco dentro de la lista, NADA se
 * mueve de lugar bajo el cursor. Lo nuevo se acumula al final y se ofrece
 * "N nuevos · Reordenar". Al soltar (o al tocar Reordenar) se aplica el orden real.
 */

export interface StableOrderState {
  /** Ids en el orden que se está mostrando. */
  order: string[];
  /** Ids que llegaron mientras la lista estaba congelada (se muestran al final). */
  pending: string[];
}

export const EMPTY_ORDER: StableOrderState = { order: [], pending: [] };

/**
 * Próximo orden a mostrar.
 * @param prev   lo que se estaba mostrando
 * @param next   el orden "real" (ya filtrado y ordenado)
 * @param frozen true si hay puntero o foco dentro de la lista
 */
export function stableOrder(prev: StableOrderState, next: string[], frozen: boolean): StableOrderState {
  if (!frozen) return { order: [...next], pending: [] };
  const present = new Set(next);
  // Lo que ya estaba se queda en su lugar (salvo que haya desaparecido del filtro).
  const kept = prev.order.filter((id) => present.has(id));
  const known = new Set(kept);
  const pending = next.filter((id) => !known.has(id));
  return { order: [...kept, ...pending], pending };
}

/** ¿El orden mostrado difiere del real? (para ofrecer "Reordenar"). */
export function isStale(state: StableOrderState, next: string[]): boolean {
  if (state.order.length !== next.length) return true;
  return state.order.some((id, i) => id !== next[i]);
}
