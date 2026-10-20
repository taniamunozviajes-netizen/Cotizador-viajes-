/**
 * Qué hace el copiloto con un AJUSTE escrito en el hilo (T1.1–T1.4). PURO: la UI
 * (useSearchController) y el banco de evaluación usan la misma decisión.
 *
 *  - "applied": se entendió todo y no toca fechas ni origen → se aplica ya.
 *  - "confirm": toca fechas u origen → diff visible ("Salida: 15/03 → 01/04") que se
 *    aplica recién con "Aplicar". Nunca se cambia una fecha en silencio.
 *  - "clarify": quedó un número o una fecha sin interpretar → no se aplica nada; se
 *    pregunta, ofreciendo lo que sí se entendió como propuesta.
 *  - "none": no es un ajuste.
 *
 * `needsSearch`: el cambio vuelve viejos los resultados en pantalla (ruta, fechas,
 * noches, pasajeros, escalas máximas). Un filtro posterior (presupuesto, escalas
 * largas, días de la semana, pesos) no necesita volver a buscar.
 */

import type { QuoteIntent } from "@/lib/quote/session";
import { intentDiff, intentPatch, refineIntent, type RefineOptions } from "@/lib/quote/refineIntent";

export interface RefineProposal {
  /** Intención completa propuesta. */
  intent: QuoteIntent;
  /** Solo las claves que cambian (lo que se aplica). */
  patch: Partial<QuoteIntent>;
  changes: string[];
  /** Líneas "Campo: antes → después". */
  diff: string[];
  needsSearch: boolean;
}

export type RefineTurn =
  | ({ kind: "applied" } & RefineProposal)
  | ({ kind: "confirm" } & RefineProposal)
  | { kind: "clarify"; unparsed: string[]; partial: RefineProposal | null }
  | { kind: "none" };

export function refineTurn(current: QuoteIntent, text: string, opts: RefineOptions = {}): RefineTurn {
  const r = refineIntent(current, text, opts);
  if (!r.understood) {
    if (!r.unparsed.length) return { kind: "none" };
    const p = r.partial;
    const diff = p ? intentDiff(current, p.intent) : [];
    return {
      kind: "clarify",
      unparsed: r.unparsed,
      partial: p
        ? {
            intent: p.intent,
            patch: intentPatch(current, p.intent),
            changes: p.changes,
            diff,
            // Ruta, fechas, noches o pasajeros: lo que está en pantalla queda viejo.
            needsSearch: diff.length > 0,
          }
        : null,
    };
  }
  const proposal: RefineProposal = {
    intent: r.intent,
    patch: intentPatch(current, r.intent),
    changes: r.changes,
    diff: intentDiff(current, r.intent),
    needsSearch: r.affectsSearch,
  };
  return r.needsConfirmation ? { kind: "confirm", ...proposal } : { kind: "applied", ...proposal };
}

/** Texto de la repregunta cuando quedó algo sin interpretar. */
export function clarifyText(turn: Extract<RefineTurn, { kind: "clarify" }>): string {
  const bits = turn.unparsed.map((u) => `“${u}”`).join(", ");
  return turn.partial
    ? `No entendí del todo: no supe qué hacer con ${bits}, así que no cambié nada. ¿Querés decir esto? ${turn.partial.changes.join(" · ")}.`
    : `No entendí ${bits} y no cambié nada. Probá con: “salir el 10, 11 o 12”, “volver entre 15 y 20 días después”, “en abril” o “7 a 10 noches”.`;
}
