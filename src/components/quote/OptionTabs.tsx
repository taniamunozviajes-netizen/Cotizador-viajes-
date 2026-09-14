"use client";

import { useState } from "react";
import { IconPlus } from "@/components/icons";
import { optionTotals } from "@/lib/quote/v2/selectors";
import type { QuoteActionV2, QuoteSessionV2 } from "@/lib/quote/v2/types";
import { amount } from "@/lib/ui/money";

interface Props {
  session: QuoteSessionV2;
  dispatch: (a: QuoteActionV2) => void;
  /** En el editor se puede renombrar y eliminar la opción activa. */
  editable?: boolean;
  /** Eliminar una opción (con deshacer en el contenedor). */
  onRemove: (optionId: string) => void;
}

/**
 * Pestañas de opción (A / B / +). Cada pestaña muestra su total: comparar opciones es
 * leer dos números, sin cambiar de pestaña. La activa es el destino de "Agregar".
 * "+" duplica la activa (el caso real: la misma propuesta con otro hotel).
 */
export default function OptionTabs({ session, dispatch, editable = false, onRemove }: Props) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const many = session.options.length > 1;

  return (
    <div className="qb-options" role="tablist" aria-label="Opciones de la cotización">
      {session.options.map((o) => {
        const active = o.id === session.activeOptionId;
        const t = optionTotals(o);
        if (renaming === o.id) {
          return (
            <input
              key={o.id}
              className="qb-option-rename"
              defaultValue={o.label}
              autoFocus
              aria-label="Nombre de la opción"
              maxLength={24}
              onBlur={(e) => {
                dispatch({ type: "RENAME_OPTION", optionId: o.id, label: e.currentTarget.value });
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setRenaming(null);
              }}
            />
          );
        }
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            className="qb-option"
            title={editable ? "Doble clic para renombrar" : `Opción ${o.label}`}
            onClick={() => dispatch({ type: "SET_ACTIVE_OPTION", optionId: o.id })}
            onDoubleClick={() => editable && setRenaming(o.id)}
          >
            <span className="qb-option-label">{many || o.label !== "A" ? o.label : "Opción A"}</span>
            <span className="qb-option-total">{t.itemCount ? amount(t.totalUsd) : "vacía"}</span>
          </button>
        );
      })}
      <button
        type="button"
        className="qb-option-add"
        onClick={() => dispatch({ type: "ADD_OPTION" })}
        aria-label="Nueva opción (duplica la actual)"
        title="Nueva opción: duplica la actual"
      >
        <IconPlus size={14} />
      </button>
      {editable && many && (
        <button
          type="button"
          className="ws-link-btn qb-option-remove"
          onClick={() => onRemove(session.activeOptionId)}
        >
          Eliminar opción
        </button>
      )}
    </div>
  );
}
