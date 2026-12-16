"use client";

import { AnimatePresence, motion } from "motion/react";
import { perPaxUsd, sellUsd } from "@/lib/quote/v2/selectors";
import { spring } from "@/lib/ui/motion";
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
  /** Ítem recién agregado (se resalta un instante). */
  highlightId?: string;
}

/**
 * Ítems de la opción en el orden del viaje (vuelo, hoteles por fecha, traslados…).
 * Venta a la derecha; el por persona solo si el precio cubre a más de uno.
 */
const REF_SOURCE: Record<string, string> = { itamx: "ITA Matrix", gflights: "Google Flights", searchapi: "Google Flights", travelpayouts: "Travelpayouts", kiwi: "Kiwi MCP" };

export default function QuoteItems({ option, onRemove, flagged, repricing = [], highlightId }: Props) {
  return (
    <ul className="qb-items">
      <AnimatePresence initial={false}>
      {option.items.map((item) => {
        const status = STATUS_LABEL[item.status];
        return (
          <motion.li
            key={item.id}
            layout="position"
            initial={{ opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0 }}
            animate={{ opacity: 1, height: "auto", paddingTop: 10, paddingBottom: 10 }}
            exit={{ opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0, transition: { duration: 0.16 } }}
            transition={spring.default}
            className="qb-item"
            data-new={item.id === highlightId || undefined}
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
              {item.reference && (
                <span className="qb-item-meta qb-item-ref" data-seller title="Precio de mercado del mismo itinerario al agregarlo. No va al cliente.">
                  Referencia {REF_SOURCE[item.reference.source] ?? item.reference.source}: {usd(item.reference.usd)}
                </span>
              )}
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
          </motion.li>
        );
      })}
      </AnimatePresence>
    </ul>
  );
}
