"use client";

import { perPaxUsd, sellUsd } from "@/lib/quote/v2/selectors";
import type { ItemKind, QuoteItem, QuoteOption } from "@/lib/quote/v2/types";
import { usd } from "@/lib/ui/money";

export const KIND_LABEL: Record<ItemKind, string> = {
  flight: "Vuelo",
  hotel: "Hotel",
  transfer: "Traslado",
  insurance: "Asistencia",
  extra: "Extra",
};

const STATUS_LABEL: Partial<Record<QuoteItem["status"], string>> = {
  reference: "referencia",
  estimated: "estimado",
  stale: "no disponible",
};

interface Props {
  option: QuoteOption;
  onRemove: (itemId: string) => void;
  /** Ítems con un aviso de fechas (se marcan). */
  flagged?: Set<string>;
  repricing?: string[];
}

/**
 * Ítems de la opción en el orden del viaje (vuelo, hoteles por fecha, traslados…).
 * Venta a la derecha; el por persona solo si el precio cubre a más de uno.
 */
export default function QuoteItems({ option, onRemove, flagged, repricing = [] }: Props) {
  return (
    <ul className="qb-items">
      {option.items.map((item) => {
        const status = STATUS_LABEL[item.status];
        return (
          <li
            key={item.id}
            className="qb-item"
            data-flagged={flagged?.has(item.id) || undefined}
            data-busy={repricing.includes(item.id) || undefined}
          >
            <div className="qb-item-main">
              <span className="qb-item-kind">
                {KIND_LABEL[item.kind]}
                {status && <span className={`qb-status is-${item.status}`}>{status}</span>}
              </span>
              <span className="qb-item-title">{item.title}</span>
              {item.meta && <span className="qb-item-meta">{item.meta}</span>}
            </div>
            <div className="qb-item-price">
              <span className="qb-num">{usd(sellUsd(item, option))}</span>
              {item.pricedPax > 1 && (
                <span className="qb-item-pp">{usd(perPaxUsd(item, option))} c/u</span>
              )}
            </div>
            <button
              type="button"
              className="ws-item-x"
              aria-label={`Quitar ${item.title}`}
              title="Quitar"
              onClick={() => onRemove(item.id)}
            >
              ×
            </button>
          </li>
        );
      })}
    </ul>
  );
}
