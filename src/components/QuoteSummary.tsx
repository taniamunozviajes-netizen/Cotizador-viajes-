"use client";

import {
  activeOption,
  dateIssues,
  optionTotals,
  perPaxUsd,
  sellUsd,
} from "@/lib/quote/v2/selectors";
import type { QuoteItem, QuoteSessionV2 } from "@/lib/quote/v2/types";

/** US$ sin decimales, criterio único de la UI para montos de la cotización. */
function usd(n: number) {
  return `US$ ${Math.round(n).toLocaleString("es-AR")}`;
}

const KIND_LABEL: Record<QuoteItem["kind"], string> = {
  flight: "Vuelo",
  hotel: "Hotel",
  transfer: "Traslado",
  insurance: "Seguro",
  extra: "Extra",
};

interface Props {
  session: QuoteSessionV2;
  /** "card" = tarjeta con título (default); "pane" = contenido suelto dentro de la columna. */
  variant?: "card" | "pane";
  /** Quitar un ítem (con deshacer en el contenedor). */
  onRemove?: (itemId: string) => void;
}

/**
 * Resumen de la opción activa de la cotización (modelo v2).
 *
 * Puente hasta el quote builder (F5): lista los ítems con su precio de VENTA, y
 * debajo neto + margen + redondeo = total, que siempre cuadra porque sale de
 * `optionTotals`. Un vuelo de referencia se muestra marcado (no vendible).
 * NOTA: el export a PDF / texto copiable queda fuera de esta iteración.
 */
export default function QuoteSummary({ session, variant = "card", onRemove }: Props) {
  const option = activeOption(session);
  if (option.items.length === 0) return null;
  const isPane = variant === "pane";

  const totals = optionTotals(option);
  const issues = dateIssues(option);
  const hasReference = option.items.some((i) => i.status === "reference");
  const bookingUrl = option.items.find((i) => i.kind === "flight")?.ref?.flight?.bookingUrl;
  const pax = option.items.find((i) => i.kind === "flight")?.pricedPax ?? option.items[0].pricedPax;

  return (
    <div className={isPane ? "ws-quote-summary" : "card pad"}>
      {!isPane && (
      <div className="card-head" style={{ padding: 0, border: 0, marginBottom: 6 }}>
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v16M8 8h8M8 12h8" /></svg>
          <h2>Cotización · Opción {option.label}</h2>
        </div>
      </div>
      )}

      {issues.map((i) => (
        <div key={i.itemId} className="error" style={{ marginTop: 4, marginBottom: 10 }}>
          {i.message} Reajustá las fechas del hotel.
        </div>
      ))}

      {option.items.map((item) => (
        <div key={item.id} className="summary-line">
          <span>
            {KIND_LABEL[item.kind]} {item.title}
            {item.meta ? ` · ${item.meta}` : ""}
            {item.status === "reference" ? " · precio de referencia" : ""}
            {item.pricedPax > 1 ? ` · ${usd(perPaxUsd(item, option))} por persona` : ""}
          </span>
          <span className="price">
            {usd(sellUsd(item, option))}
            {onRemove && (
              <button
                type="button"
                className="ws-item-x"
                aria-label={`Quitar ${item.title}`}
                title="Quitar"
                onClick={() => onRemove(item.id)}
              >
                ×
              </button>
            )}
          </span>
        </div>
      ))}

      {option.items.some((i) => i.currencyNote) && (
        <p className="muted" style={{ marginTop: 8 }}>
          {option.items.filter((i) => i.currencyNote).map((i) => i.currencyNote).join(" ")}
        </p>
      )}

      {hasReference && (
        <p className="muted" style={{ marginTop: 8 }}>
          Hay un <strong>precio de referencia</strong> (no reservable): sirve para orientar, no
          para vender. Elegí un vuelo reservable antes de enviar la cotización.
        </p>
      )}

      <div className="summary-line" data-seller>
        <span>Neto</span>
        <span className="price">{usd(totals.netUsd)}</span>
      </div>
      <div className="summary-line" data-seller>
        <span>Margen {Math.round(totals.marginPct)} %</span>
        <span className="price">{usd(totals.marginUsd)}</span>
      </div>
      {totals.roundingUsd > 0 && (
        <div className="summary-line">
          <span>Redondeo</span>
          <span className="price">{usd(totals.roundingUsd)}</span>
        </div>
      )}

      <div className="summary-total">
        <div>
          <div className="cap">Total al cliente (USD)</div>
          {pax > 1 && (
            <div className="sub">
              {pax} pasajeros · {usd(totals.perPaxUsd)} por persona
            </div>
          )}
        </div>
        <div className="amount">{usd(totals.totalUsd)}</div>
      </div>

      {bookingUrl && (
        <p style={{ marginTop: 14 }}>
          <a href={bookingUrl} target="_blank" rel="noopener noreferrer">
            Link de reserva del vuelo ↗
          </a>
        </p>
      )}
    </div>
  );
}
