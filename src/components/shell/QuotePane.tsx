"use client";

import { useCallback, useEffect, useState } from "react";
import { IconChevronRight, IconExpand, IconPlus } from "@/components/icons";
import OptionTabs from "@/components/quote/OptionTabs";
import QuoteEditor, { type ManualDraft } from "@/components/quote/QuoteEditor";
import QuoteItems from "@/components/quote/QuoteItems";
import QuoteTotals from "@/components/quote/QuoteTotals";
import type { SearchController } from "@/app/useSearchController";
import type { PaneLayout, PaneState } from "@/lib/ui/layout";
import { ageLabel, oldestPricedAt, suggestedSlots } from "@/lib/quote/v2/builder";
import { canReprice } from "@/lib/quote/v2/reprice";
import { activeOption, dateIssues, optionTotals, staleItems } from "@/lib/quote/v2/selectors";
import { amount } from "@/lib/ui/money";
import { flyToQuote } from "@/lib/ui/fly";
import PriceDigits from "@/components/motion/PriceDigits";

interface Props {
  c: SearchController;
  pane: PaneLayout;
  onToggle: () => void;
  onSetState: (state: PaneState) => void;
  onPreview: () => void;
  previewing: boolean;
}

/** Hora actual que avanza cada minuto (para "hace 12 min") sin romper la hidratación. */
function useNow(): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/**
 * Columna de la cotización: el quote builder. Estados (layout.ts):
 *  - rail (64): cantidad, total y un punto si hay algo que revisar.
 *  - compact (280) / normal (320): opciones, ítems, totales, avisos, vista previa.
 *  - editor (560): lo anterior + tabla editable, extras manuales, pax, texto al cliente.
 * No hay botón "Guardar": la cotización se autoguarda (estado en la barra superior).
 */
export default function QuotePane({ c, pane, onToggle, onSetState, onPreview, previewing }: Props) {
  const session = c.session;
  const option = activeOption(session);
  const totals = optionTotals(option);
  const empty = option.items.length === 0;
  const now = useNow();
  const [draft, setDraft] = useState<ManualDraft | null>(null);
  const clearDraft = useCallback(() => setDraft(null), []);

  // "Agregar" en el workspace → el precio viaja hasta el total de la cotización.
  const change = c.lastChange;
  useEffect(() => {
    if (change?.kind === "add") flyToQuote();
  }, [change?.id, change?.kind]);
  const highlightId = change?.kind === "add" ? change.itemId : undefined;

  const issues = dateIssues(option);
  const stale = now ? staleItems(option, new Date(now).toISOString()) : [];
  const repriceable = stale.filter(canReprice);
  const unavailable = option.items.filter((i) => i.status === "stale");
  const alert = issues.length > 0 || unavailable.length > 0 || repriceable.length > 0;

  if (pane.state === "rail") {
    return (
      <aside className="ws-pane ws-quote" data-state="rail" aria-label="Cotización">
        <button
          type="button"
          className="ws-rail-btn ws-quote-rail"
          onClick={onToggle}
          aria-label={`Abrir cotización · total ${amount(totals.totalUsd)} dólares${alert ? " · hay avisos" : ""}`}
          title="Abrir cotización"
        >
          <span className="ws-rail-count" data-alert={alert || undefined}>
            {option.items.length}
          </span>
          <span className="ws-rail-total">{empty ? "—" : <PriceDigits value={totals.totalUsd} format={amount} />}</span>
          <span className="ws-rail-label">
            Cotización{session.options.length > 1 ? ` · ${option.label}` : ""}
          </span>
        </button>
      </aside>
    );
  }

  const isEditor = pane.state === "editor";
  const compact = pane.state === "compact";
  const slots = empty ? [] : suggestedSlots(option);
  const oldest = oldestPricedAt(option);

  return (
    <aside className="ws-pane ws-quote" data-state={pane.state} aria-label="Cotización">
      <div className="ws-pane-inner">
        <div className="ws-pane-head qb-head">
          <input
            className="qb-client"
            value={session.clientName ?? ""}
            placeholder="Nombre del cliente"
            aria-label="Nombre del cliente"
            onChange={(e) => c.dispatch({ type: "SET_CLIENT_NAME", name: e.target.value })}
          />
          <button
            type="button"
            className="ws-icon-btn sm"
            onClick={() => onSetState(isEditor ? "normal" : "editor")}
            aria-label={isEditor ? "Achicar editor" : "Abrir editor detallado"}
            title={isEditor ? "Achicar" : "Editor detallado"}
          >
            {isEditor ? <IconChevronRight size={16} /> : <IconExpand size={15} />}
          </button>
          {!isEditor && (
            <button type="button" className="ws-icon-btn sm" onClick={onToggle} aria-label="Contraer cotización" title="Contraer">
              <IconChevronRight size={16} />
            </button>
          )}
        </div>

        <div className="qb-options-bar">
          <OptionTabs session={session} dispatch={c.dispatch} editable={isEditor} onRemove={c.removeOption} />
        </div>

        <div className="ws-pane-body qb-body">
          {issues.map((i) => (
            <div key={i.itemId} className="qb-alert" role="alert">
              {i.message}
            </div>
          ))}
          {unavailable.length > 0 && (
            <div className="qb-alert" role="alert">
              {unavailable.length === 1 ? `${unavailable[0].title} ya no está disponible.` : `${unavailable.length} ítems ya no están disponibles.`} Buscá una alternativa o quitalo.
            </div>
          )}
          {!empty && oldest && (
            <div className="qb-freshness" data-seller>
              <span>
                {c.repriceNote ?? `Precios verificados ${ageLabel(oldest, now || Date.parse(oldest))}`}
                {repriceable.length > 0 && !c.repriceNote && ` · ${repriceable.length} a revisar`}
              </span>
              {option.items.some(canReprice) && (
                <button
                  type="button"
                  className="ws-link-btn"
                  disabled={c.repricing.length > 0}
                  onClick={() => c.repriceItems(option.items)}
                >
                  {c.repricing.length ? "Re-cotizando…" : "Re-cotizar"}
                </button>
              )}
            </div>
          )}

          {isEditor ? (
            <QuoteEditor
              session={session}
              option={option}
              dispatch={c.dispatch}
              onRemove={c.removeItem}
              onAddManual={c.addManual}
              onReprice={c.repriceItems}
              repricing={c.repricing}
              draft={draft}
              onDraftUsed={clearDraft}
            />
          ) : empty ? (
            <div className="ws-empty">
              <p className="ws-empty-title">Opción {option.label} vacía</p>
              <p className="ws-empty-text">Elegí un vuelo o un hotel en el workspace y tocá “Agregar”.</p>
            </div>
          ) : (
            <>
              <QuoteItems option={option} onRemove={c.removeItem} flagged={new Set(issues.map((i) => i.itemId))} repricing={c.repricing} highlightId={highlightId} />
              {!compact && slots.length > 0 && (
                <div className="qb-slots" data-seller>
                  {slots.map((s) => (
                    <button
                      key={s.kind}
                      type="button"
                      className="qb-slot"
                      onClick={() => {
                        setDraft(s);
                        onSetState("editor");
                      }}
                    >
                      <IconPlus size={12} />
                      {s.kind === "transfer" ? "Traslados" : "Asistencia"}
                    </button>
                  ))}
                </div>
              )}
            </>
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

        {!empty && (
          <div className="qb-foot">
            <QuoteTotals option={option} pax={session.pax} dispatch={c.dispatch} compact={compact} />
            <button type="button" className={previewing ? "ws-btn qb-preview" : "ws-btn-primary qb-preview"} onClick={onPreview}>
              {previewing ? "Cerrar vista previa" : "Vista previa"}
            </button>
          </div>
        )}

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
