/**
 * Reducer PURO del QuoteSession v2. Son las mismas acciones que va a proponer la IA
 * (F10): todo cambio de la cotización es una acción visible, reversible y testeable.
 */

import { DEFAULT_PAX } from "./items";
import type { QuoteActionV2, QuoteOption, QuoteSessionV2 } from "./types";
import { EMPTY_THREAD, threadReducer } from "@/lib/copilot/thread";
import { EMPTY_SEARCH_STATE, searchStateReducer } from "@/lib/copilot/state";

const LABELS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function newOption(label: string, markupPercent: number): QuoteOption {
  return { id: `opt-${label.toLowerCase()}`, label, items: [], markupPercent, rounding: 0 };
}

/** Estado inicial: una opción "A" vacía con el markup de la agencia. */
export function initialQuoteSessionV2(markupPercent = 25): QuoteSessionV2 {
  const a = newOption("A", markupPercent);
  return {
    schemaVersion: 2,
    intent: {},
    pax: { ...DEFAULT_PAX },
    currency: "USD",
    options: [a],
    activeOptionId: a.id,
    hotelSearch: null,
    clientMode: false,
  };
}

/** Siguiente rótulo libre ("A", "B", …) y un id que no choque. */
function nextLabel(options: QuoteOption[]): string {
  const used = new Set(options.map((o) => o.label));
  for (const l of LABELS) if (!used.has(l)) return l;
  return `${options.length + 1}`;
}

function uniqueId(base: string, options: QuoteOption[]): string {
  const ids = new Set(options.map((o) => o.id));
  if (!ids.has(base)) return base;
  let n = 2;
  while (ids.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** Aplica `fn` a la opción `optionId` (o la activa). */
function updateOption(
  s: QuoteSessionV2,
  optionId: string | undefined,
  fn: (o: QuoteOption) => QuoteOption,
): QuoteSessionV2 {
  const target = optionId ?? s.activeOptionId;
  return { ...s, options: s.options.map((o) => (o.id === target ? fn(o) : o)) };
}

/** Hoteles ordenados por fecha; el resto conserva el orden de carga. */
function sortItems(items: QuoteOption["items"]): QuoteOption["items"] {
  const order = { flight: 0, hotel: 1, transfer: 2, insurance: 3, extra: 4 } as const;
  return [...items].sort((a, b) => {
    const k = order[a.kind] - order[b.kind];
    if (k !== 0) return k;
    if (a.kind === "hotel") return (a.startDate ?? "").localeCompare(b.startDate ?? "");
    return 0;
  });
}

export function quoteReducerV2(s: QuoteSessionV2, a: QuoteActionV2): QuoteSessionV2 {
  switch (a.type) {
    case "ADD_ITEM": {
      // F6: una estructura con riesgos ALTOS (dos tickets separados, un tramo sin
      // verificar) no entra sin que el vendedor los haya visto. No es paternalismo:
      // es que el costo del error lo paga un pasajero varado en un aeropuerto.
      const structure = a.item.ref?.tripStructure;
      const needsAck =
        structure && (structure.risks.some((r) => r.severity === "high") || !structure.sellable);
      if (needsAck && !a.ackRisks) return s;

      // Un vuelo reemplaza al vuelo de la opción (1 ida y vuelta por opción por ahora).
      const mode = a.mode ?? (a.item.kind === "flight" ? "replace-kind" : "append");
      return updateOption(s, a.optionId, (o) => {
        const rest =
          mode === "replace-kind"
            ? o.items.filter((i) => i.kind !== a.item.kind)
            : o.items.filter((i) => i.id !== a.item.id);
        return { ...o, items: sortItems([...rest, a.item]) };
      });
    }
    case "REMOVE_ITEM":
      return updateOption(s, a.optionId, (o) => ({
        ...o,
        items: o.items.filter((i) => i.id !== a.itemId),
      }));
    case "REMOVE_KIND":
      return updateOption(s, a.optionId, (o) => ({
        ...o,
        items: o.items.filter((i) => i.kind !== a.kind),
      }));
    case "RESTORE_ITEM":
      return updateOption(s, a.optionId, (o) => {
        if (o.items.some((i) => i.id === a.item.id)) return o;
        const items = [...o.items];
        items.splice(Math.max(0, Math.min(a.index, items.length)), 0, a.item);
        return { ...o, items };
      });
    case "SET_ITEM_MARKUP":
      return updateOption(s, a.optionId, (o) => ({
        ...o,
        items: o.items.map((i) => (i.id === a.itemId ? { ...i, markupPercent: a.percent } : i)),
      }));
    case "UPDATE_ITEM": {
      const patch = { ...a.patch };
      if (typeof patch.netUsd === "number") patch.netUsd = Math.max(0, Math.round(patch.netUsd * 100) / 100);
      if (typeof patch.title === "string" && !patch.title.trim()) delete patch.title;
      return updateOption(s, a.optionId, (o) => ({
        ...o,
        items: o.items.map((i) => (i.id === a.itemId ? { ...i, ...patch } : i)),
      }));
    }
    case "REPRICE_ITEM":
      return updateOption(s, a.optionId, (o) => ({
        ...o,
        items: o.items.map((i) =>
          i.id === a.itemId ? { ...i, netUsd: a.netUsd, pricedAt: a.pricedAt, status: a.status } : i,
        ),
      }));
    case "ADD_OPTION": {
      // Duplica la opción activa: el caso real es "la misma propuesta con otro hotel".
      const src = s.options.find((o) => o.id === s.activeOptionId) ?? s.options[0];
      const label = nextLabel(s.options);
      const copy: QuoteOption = {
        ...src,
        id: uniqueId(`opt-${label.toLowerCase()}`, s.options),
        label,
        items: src.items.map((i) => ({ ...i })),
      };
      return { ...s, options: [...s.options, copy], activeOptionId: copy.id };
    }
    case "REMOVE_OPTION": {
      if (s.options.length <= 1) return s; // siempre queda al menos una opción
      const options = s.options.filter((o) => o.id !== a.optionId);
      if (options.length === s.options.length) return s;
      const activeOptionId =
        s.activeOptionId === a.optionId ? options[0].id : s.activeOptionId;
      return { ...s, options, activeOptionId };
    }
    case "RENAME_OPTION":
      return updateOption(s, a.optionId, (o) => ({ ...o, label: a.label.trim() || o.label }));
    case "SET_ACTIVE_OPTION":
      return s.options.some((o) => o.id === a.optionId) ? { ...s, activeOptionId: a.optionId } : s;
    case "SET_OPTION_MARKUP":
      return updateOption(s, a.optionId, (o) => ({ ...o, markupPercent: a.percent }));
    case "SET_ROUNDING":
      return updateOption(s, a.optionId, (o) => ({ ...o, rounding: a.rounding }));
    case "SET_OPTION_TEXT":
      return updateOption(s, a.optionId, (o) => ({
        ...o,
        ...(a.includes !== undefined ? { includes: a.includes } : {}),
        ...(a.excludes !== undefined ? { excludes: a.excludes } : {}),
      }));
    case "SET_VALID_UNTIL":
      return { ...s, validUntil: a.date || undefined };
    case "SET_PAX":
      return { ...s, pax: a.pax };
    case "SET_INTENT":
      return { ...s, intent: { ...s.intent, ...a.intent } };
    case "SET_HOTEL_SEARCH":
      return { ...s, hotelSearch: a.search };
    case "SET_CLIENT_MODE":
      return { ...s, clientMode: a.on };
    case "SET_CLIENT_NAME":
      return { ...s, clientName: a.name };
    case "THREAD":
      return { ...s, thread: threadReducer(s.thread ?? EMPTY_THREAD, a.action) };
    case "COPILOT":
      return { ...s, copilot: searchStateReducer(s.copilot ?? EMPTY_SEARCH_STATE, a.action) };
    case "HYDRATE":
      return a.session;
    case "RESET": {
      const markup = (s.options.find((o) => o.id === s.activeOptionId) ?? s.options[0])
        ?.markupPercent;
      return initialQuoteSessionV2(markup ?? 25);
    }
    default:
      return s;
  }
}
