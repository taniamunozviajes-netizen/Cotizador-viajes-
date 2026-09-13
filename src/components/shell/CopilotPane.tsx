"use client";

import GridInsight from "@/components/GridInsight";
import TripBrief from "@/components/TripBrief";
import { useState } from "react";
import { IconChevronLeft, IconChevronRight, IconSpark } from "@/components/icons";
import type { SearchController } from "@/app/useSearchController";
import type { PaneLayout } from "@/lib/ui/layout";

interface Props {
  c: SearchController;
  pane: PaneLayout;
  onToggle: () => void;
  /** Rótulo del atajo de abrir/cerrar, según plataforma. */
  toggleKeys: string;
}

/** Toma el primer código IATA de un campo separado por comas. */
function firstCode(s: string): string {
  return (s.split(",")[0] ?? "").trim().toUpperCase();
}

/**
 * Columna del copiloto. En F2 aloja las superficies de IA que ya existían (el brief
 * y el chat de la grilla) sin rediseñarlas; la unificación en un solo hilo es F10.
 *
 * Estados: `rail` (56px: ícono + estado del agente), abierto (`normal`/`wide`) y
 * `overlay` (pantallas < 1280: flota sobre el workspace en vez de empujarlo).
 */
export default function CopilotPane({ c, pane, onToggle, toggleKeys }: Props) {
  const open = pane.state !== "rail";
  const [phrase, setPhrase] = useState("");
  const recent = c.refineThread.slice(-4);

  function sendRefine() {
    const text = phrase.trim();
    if (!text) return;
    c.handleRefine(text);
    setPhrase("");
  }
  const researchMode =
    c.research || c.researchStreaming || (c.session.intent.route?.destinations?.length ?? 0) >= 2;

  return (
    <aside
      className="ws-pane ws-copilot"
      data-state={pane.state}
      aria-label="Copiloto"
      style={pane.state === "overlay" ? ({ "--overlay-w": `${pane.overlayWidth}px` } as React.CSSProperties) : undefined}
    >
      {!open && (
        <button
          type="button"
          className="ws-rail-btn"
          onClick={onToggle}
          aria-label={`Abrir copiloto (${toggleKeys})`}
          title={`Abrir copiloto (${toggleKeys})`}
        >
          <span className="ws-rail-icon" data-busy={c.busy || undefined}>
            <IconSpark size={18} />
          </span>
          <span className="ws-rail-label">Copiloto</span>
        </button>
      )}

      {open && (
        <div className="ws-pane-inner">
          <div className="ws-pane-head">
            <span className="ws-pane-title">
              <IconSpark size={16} />
              Copiloto
            </span>
            <span className="ws-grow" />
            <button
              type="button"
              className="ws-icon-btn sm"
              onClick={onToggle}
              aria-label={`Contraer copiloto (${toggleKeys})`}
              title={`Contraer (${toggleKeys})`}
            >
              <IconChevronLeft size={16} />
            </button>
          </div>

          <div className="ws-pane-body">
            <TripBrief
              loading={c.flightLoading}
              onSearch={c.searchFlights}
              onPrefill={c.setPrefill}
              onResearch={c.runResearch}
              researchLoading={c.researchLoading}
              defaultMarket="US"
            />

            {researchMode && (
              <label
                className="ws-check"
                title="La IA elige la próxima estrategia mirando qué mejoró (sin ver precios). Se mide contra el orden determinista."
              >
                <input
                  type="checkbox"
                  checked={c.researchDirected}
                  disabled={c.researchLoading || c.researchStreaming}
                  onChange={(e) => c.setDirected(e.target.checked)}
                />
                IA elige la estrategia (beta)
              </label>
            )}

            {c.discovery && c.calendarForm && (
              <GridInsight
                grid={c.discovery}
                destination={firstCode(c.calendarForm.destination)}
                onDeploy={c.deepenFromGrid}
                deployLoading={c.researchLoading}
              />
            )}
          </div>

          {/* Ajuste del pedido en lenguaje natural: las restricciones que se dicen acá
              ("no puede salir un domingo") se vuelven chips en la barra y estado. */}
          <div className="ws-refine">
            {recent.length > 0 && (
              <div className="ws-refine-log" aria-live="polite">
                {recent.map((m, i) => (
                  <p key={i} className={`ws-refine-msg ${m.role === "user" ? "is-user" : ""}`}>
                    {m.text}
                  </p>
                ))}
              </div>
            )}
            <form
              className="ws-refine-field"
              onSubmit={(e) => {
                e.preventDefault();
                sendRefine();
              }}
            >
              <input
                type="text"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                placeholder="Ajustá el pedido: “no puede salir un domingo”…"
                aria-label="Ajustar el pedido"
              />
              <button type="submit" className="ws-send" aria-label="Aplicar ajuste" disabled={!phrase.trim() || c.researchChatBusy}>
                <IconChevronRight size={16} />
              </button>
            </form>
          </div>
        </div>
      )}
    </aside>
  );
}
