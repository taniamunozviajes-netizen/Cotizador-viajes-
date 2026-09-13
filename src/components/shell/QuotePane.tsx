"use client";

import QuoteSummary from "@/components/QuoteSummary";
import { IconChevronRight, IconMinus, IconPlus } from "@/components/icons";
import type { SearchController } from "@/app/useSearchController";
import type { PaneLayout } from "@/lib/ui/layout";
import { activeOption, optionTotals } from "@/lib/quote/v2/selectors";

interface Props {
  c: SearchController;
  pane: PaneLayout;
  onToggle: () => void;
}

function usd(n: number) {
  return `US$ ${Math.round(n).toLocaleString("es-AR")}`;
}

/**
 * Columna de la cotización. Siempre visible: en `rail` queda el total y la cantidad
 * de ítems. En F2 muestra el resumen puenteado; el quote builder completo es F5.
 * El margen de la opción vive acá (antes era el "margen global" del header).
 */
export default function QuotePane({ c, pane, onToggle }: Props) {
  const option = activeOption(c.session);
  const totals = optionTotals(option);
  const empty = option.items.length === 0;

  if (pane.state === "rail") {
    return (
      <aside className="ws-pane ws-quote" data-state="rail" aria-label="Cotización">
        <button
          type="button"
          className="ws-rail-btn ws-quote-rail"
          onClick={onToggle}
          aria-label={`Abrir cotización · total ${usd(totals.totalUsd)}`}
          title="Abrir cotización"
        >
          <span className="ws-rail-count">{option.items.length}</span>
          <span className="ws-rail-total">{empty ? "—" : Math.round(totals.totalUsd).toLocaleString("es-AR")}</span>
          <span className="ws-rail-label">Cotización</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="ws-pane ws-quote" data-state={pane.state} aria-label="Cotización">
      <div className="ws-pane-inner">
        <div className="ws-pane-head">
          <span className="ws-pane-title">
            Cotización
            <span className="ws-pane-sub">Opción {option.label}</span>
          </span>
          <span className="ws-grow" />
          <button
            type="button"
            className="ws-icon-btn sm"
            onClick={onToggle}
            aria-label="Contraer cotización"
            title="Contraer"
          >
            <IconChevronRight size={16} />
          </button>
        </div>

        <div className="ws-pane-body">
          <div className="ws-markup" data-seller>
            <span className="ws-markup-label">Margen de la opción</span>
            <button
              type="button"
              className="ws-icon-btn sm"
              aria-label="Bajar margen"
              onClick={() => c.setGlobalMarkup(Math.max(0, c.globalMarkup - 1))}
            >
              <IconMinus size={14} />
            </button>
            <span className="ws-markup-value">{c.globalMarkup}%</span>
            <button
              type="button"
              className="ws-icon-btn sm"
              aria-label="Subir margen"
              onClick={() => c.setGlobalMarkup(Math.min(100, c.globalMarkup + 1))}
            >
              <IconPlus size={14} />
            </button>
          </div>

          {empty ? (
            <div className="ws-empty">
              <p className="ws-empty-title">Todavía no hay nada en la cotización</p>
              <p className="ws-empty-text">Elegí un vuelo o un hotel en el workspace y aparece acá con su precio.</p>
            </div>
          ) : (
            <QuoteSummary session={c.session} variant="pane" onRemove={c.removeItem} />
          )}

          {c.session.clientMode && (
            <p className="ws-client-mode-note">
              Modo cliente: neto, margen y proveedores ocultos.{" "}
              <button type="button" className="ws-link-btn" onClick={c.toggleClientMode}>
                Salir
              </button>
            </p>
          )}
        </div>

        {c.lastChange && (
          <div className="ws-undo" role="status" key={c.lastChange.id}>
            <span>{c.lastChange.text}</span>
            <button type="button" className="ws-link-btn" onClick={c.undoLast}>
              Deshacer
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
