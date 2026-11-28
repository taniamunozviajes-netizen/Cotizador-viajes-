"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import GridInsight from "@/components/GridInsight";
import TripBrief from "@/components/TripBrief";
import Orb from "@/components/motion/Orb";
import { IconChevronLeft, IconChevronRight, IconExpand, IconExternal, IconMinus, IconSpark, IconStop } from "@/components/icons";
import type { SearchController } from "@/app/useSearchController";
import type { PaneLayout, PaneState } from "@/lib/ui/layout";
import type { ThreadEntry } from "@/lib/copilot/thread";
import { AUTONOMY_LEVELS, offerQuestions, offerTag, parseAutonomy } from "@/lib/copilot/autonomy";
import { BUDGET_OPTIONS, budgetLabel } from "@/lib/copilot/agent/client";
import { spring } from "@/lib/ui/motion";
import { intentTokens } from "./TopBar";
import { payingPax } from "@/lib/copilot/pricing";
import OptionCards, { OptionCard } from "@/components/copilot/OptionCards";
import { AskCard, DraftTable, PlanCard, TipCard, WhyDetails, cents } from "@/components/copilot/AgentEntries";
import { REVERIFY_USD, staleDraftOptions } from "@/lib/copilot/draft";
import { optionRowOf } from "@/lib/copilot/presentation";
import { DidSummary } from "@/components/copilot/AgentActivity";

interface Props {
  c: SearchController;
  pane: PaneLayout;
  onToggle: () => void;
  /** Rótulo del atajo de abrir/cerrar, según plataforma. */
  toggleKeys: string;
  onSetState?: (state: PaneState) => void;
}

/** Toma el primer código IATA de un campo separado por comas. */
function firstCode(s: string): string {
  return (s.split(",")[0] ?? "").trim().toUpperCase();
}

const EXAMPLES = [
  "Río o Salvador, 2 adultos, desde el 20 de octubre, 7 a 10 noches",
  "Madrid desde Córdoba en noviembre, 1 semana, sin escalas largas",
  "Caribe para una familia de 4, fines de enero, hasta USD 6000",
];

function time(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
}

function Entry({ e, c }: { e: ThreadEntry; c: SearchController }) {
  switch (e.type) {
    case "message":
      return (
        <div className="cp-msg" data-role={e.role}>
          <p>{e.text}</p>
          {e.why && <WhyDetails why={e.why} />}
          {e.activityId && <Did id={e.activityId} c={c} />}
        </div>
      );
    case "plan":
      return <PlanCard plan={e} phase={c.copilotPhase} onStop={() => c.cancel("copilot")} />;
    case "options":
      return (
        <OptionCards
          rankings={e.rankings}
          discarded={e.discarded}
          onViewAll={() => c.showTab("flights")}
          totalInTab={c.flights.length}
          actions={{
            offerOf: c.offerOfRow,
            originOf: c.originOfRow,
            onAdd: c.addRowToQuote,
            onDiscard: (row) => c.discardRow(e.id, row),
            selectedOfferId: c.selectedFlight?.id,
          }}
        />
      );
    case "ask":
      return <AskCard ask={e} busy={c.copilotBusy} onAnswer={(o) => c.answerAgentQuestion(e.id, o)} />;
    case "tip": {
      const row = e.itineraryId ? optionRowOf(c.copilotState, e.itineraryId, payingPax(c.session.intent.passengers)) : null;
      const done = () => c.dispatch({ type: "THREAD", action: { type: "TIP_DONE", id: e.id } });
      return (
        <TipCard tip={e} onDone={done} onAction={e.kind === "alternatives" ? () => c.proposeAlternatives(e.id) : undefined}>
          {row && !e.done && (
            <OptionCard
              row={row}
              actions={{
                offerOf: c.offerOfRow,
                originOf: c.originOfRow,
                onAdd: (r) => {
                  c.addRowToQuote(r);
                  done();
                },
                selectedOfferId: c.selectedFlight?.id,
              }}
            />
          )}
        </TipCard>
      );
    }
    case "activity":
      return (
        <div className="cp-activity" data-done={e.done || undefined}>
          <span className="cp-activity-dot" aria-hidden="true" />
          {e.summary}
        </div>
      );
    case "system":
      return <div className="cp-system">{e.text}</div>;
    case "proposal":
      return (
        <div className="cp-proposal" data-status={e.status}>
          <div className="cp-proposal-head">
            <span className="cp-proposal-glyph" aria-hidden="true">
              ✦
            </span>
            <span className="cp-proposal-title">{e.title}</span>
            {e.status !== "pending" && <span className="cp-proposal-state">{e.status === "applied" ? "aplicada" : "descartada"}</span>}
          </div>
          {e.action.kind === "draft_quote" ? (
            <DraftTable options={e.action.options} ttlHours={c.priceTtlHours} now={new Date().toISOString()} pax={payingPax(c.session.intent.passengers)} />
          ) : (e.action.kind === "apply_intent" || e.action.kind === "set_markup") && e.action.diff.length > 0 ? (
            <ul className="cp-proposal-diff" aria-label="Cambios propuestos">
              {e.action.diff.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : (
            e.detail && <p className="cp-proposal-detail">{e.detail}</p>
          )}
          {e.status === "pending" && (
            <div className="cp-proposal-actions">
              <button
                type="button"
                className="ws-btn-primary"
                onClick={() => c.applyProposal(e.id)}
                disabled={c.busy || c.copilotBusy}
                title={c.busy || c.copilotBusy ? "Esperá a que termine lo que está corriendo (o detenelo)" : undefined}
              >
                {applyLabel(e, c)}
              </button>
              <button type="button" className="ws-btn quiet" onClick={() => c.dismissProposal(e.id)}>
                Descartar
              </button>
            </div>
          )}
        </div>
      );
  }
}

/** "Qué hice" bajo una respuesta del agente (el detalle completo, en la pestaña Actividad IA). */
function Did({ id, c }: { id: string; c: SearchController }) {
  const run = c.copilotState.activity?.find((r) => r.id === id);
  return run ? <DidSummary run={run} onOpen={() => c.showTab("activity", id)} /> : null;
}

/** "Aplicar", o lo que de verdad va a pasar al aplicar (re-verificar precios vencidos). */
function applyLabel(e: Extract<ThreadEntry, { type: "proposal" }>, c: SearchController): string {
  if (e.action.kind !== "draft_quote") return "Aplicar";
  const stale = staleDraftOptions(e.action.options, new Date().toISOString(), c.priceTtlHours).length;
  if (!stale) return "Aplicar a la cotización";
  const usd = stale * REVERIFY_USD;
  return usd > c.copilotBudget + 1e-9 ? "Aplicar sin re-verificar" : `Re-verificar y aplicar (≈ ${cents(usd)})`;
}

/**
 * Copiloto (F10): UN hilo por cotización. Arriba, el pedido del cliente como ficha
 * plegable; en el medio, la conversación con lo que el agente hace y propone; abajo,
 * una sola caja que entiende el pedido, los ajustes y las preguntas.
 *
 * Estados: `rail` (56px: ícono + estado del agente), abierto (`normal`/`wide`) y
 * `overlay` (pantallas < 1280: flota sobre el workspace en vez de empujarlo).
 */
export default function CopilotPane({ c, pane, onToggle, toggleKeys, onSetState }: Props) {
  const open = pane.state !== "rail";
  const [text, setText] = useState("");
  const entries = c.thread.entries;
  const hasIntent = Boolean(c.session.intent.route?.destinations?.length || c.session.intent.dateWindow?.start);
  const [briefOpen, setBriefOpen] = useState(false);
  // Con el agente, "BUE" ya trae dos destinos (AEP·EZE): el modo del bot solo se ofrece
  // cuando hay una comparación de destinos de verdad.
  const researchMode =
    c.research || c.researchStreaming || (!c.agentEnabled && (c.session.intent.route?.destinations?.length ?? 0) >= 2);
  const pending = entries.filter((e) => e.type === "proposal" && e.status === "pending").length;

  // El hilo se mantiene abajo del todo cuando llega algo nuevo.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [entries.length, c.copilotBusy]);

  function send(value = text) {
    if (!value.trim()) return;
    c.askCopilot(value);
    setText("");
  }

  const placeholder = !hasIntent
    ? "Pegá o escribí el pedido del cliente…"
    : c.discovery || c.research
      ? "Ajustá o preguntá: “sin escalas”, “¿qué me conviene?”…"
      : "Ajustá el pedido: “no puede salir un domingo”…";

  return (
    <aside
      className="ws-pane ws-copilot"
      data-state={pane.state}
      aria-label="Copiloto"
      style={
        pane.state === "floating"
          ? ({ "--floating-w": `${pane.overlayWidth || 480}px` } as React.CSSProperties)
          : pane.state === "overlay"
            ? ({ "--overlay-w": `${pane.overlayWidth}px` } as React.CSSProperties)
            : undefined
      }
    >
      {!open && (
        <button
          type="button"
          className="ws-rail-btn"
          onClick={onToggle}
          aria-label={`Abrir copiloto (${toggleKeys})${pending ? ` · ${pending} propuestas` : ""}`}
          title={`Abrir copiloto (${toggleKeys})`}
        >
          <span className="ws-rail-icon" data-busy={c.busy || c.copilotBusy || undefined}>
            <IconSpark size={18} />
          </span>
          {pending > 0 && <span className="ws-rail-count">{pending}</span>}
          <span className="ws-rail-label">Copiloto</span>
        </button>
      )}

      {open && (
        <div className="ws-pane-inner">
          <div className="ws-pane-head">
            <span className="ws-pane-title">
              <IconSpark size={16} />
              Copiloto {pane.state === "floating" ? "(Flotante)" : ""}
            </span>
            <span className="ws-grow" />
            {c.agentEnabled ? (
              <select
                className="cp-autonomy"
                value={String(c.copilotBudget)}
                onChange={(e) => c.setCopilotBudget(Number(e.target.value))}
                aria-label="Tope de gasto por pedido"
                title="Tope por pedido (IA + búsquedas). Lo que lo supere queda para confirmar."
              >
                {[...new Set([...BUDGET_OPTIONS, c.copilotBudget])].sort((a, b) => a - b).map((v) => (
                  <option key={v} value={String(v)}>
                    {budgetLabel(v)}
                  </option>
                ))}
              </select>
            ) : (
              <select
                className="cp-autonomy"
                value={c.autonomy}
                onChange={(e) => c.setAutonomy(parseAutonomy(e.target.value))}
                aria-label="Autonomía del copiloto"
                title={`Autonomía · ${AUTONOMY_LEVELS.find((l) => l.id === c.autonomy)?.hint ?? ""}`}
              >
                {AUTONOMY_LEVELS.map((l) => (
                  <option key={l.id} value={l.id} title={l.hint}>
                    {l.label}
                  </option>
                ))}
              </select>
            )}
            {(c.busy || c.copilotBusy || c.researchChatBusy) && (
              <button type="button" className="ws-stop cp-stop" onClick={() => c.cancel()}>
                <IconStop size={13} />
                Detener
              </button>
            )}
            {onSetState && (
              <>
                <button
                  type="button"
                  className="ws-icon-btn sm"
                  onClick={() => onSetState(pane.state === "editor" ? "normal" : "editor")}
                  aria-label={pane.state === "editor" ? "Restaurar ancho" : "Expandir ancho"}
                  title={pane.state === "editor" ? "Restaurar ancho normal" : "Expandir espacio en pantalla (560px)"}
                >
                  {pane.state === "editor" ? <IconMinus size={15} /> : <IconExpand size={15} />}
                </button>
                <button
                  type="button"
                  className="ws-icon-btn sm"
                  onClick={() => onSetState(pane.state === "floating" ? "normal" : "floating")}
                  aria-label={pane.state === "floating" ? "Acoplar al lateral" : "Abrir ventana flotante"}
                  title={pane.state === "floating" ? "Acoplar copiloto al lateral" : "Abrir como ventana flotante (libera 100% de la pantalla)"}
                >
                  <IconExternal size={14} />
                </button>
              </>
            )}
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

          <div className="ws-pane-body cp-body" ref={bodyRef}>
            {hasIntent ? (
              <details className="cp-brief" open={briefOpen} onToggle={(e) => setBriefOpen(e.currentTarget.open)}>
                <summary>
                  <span className="cp-brief-title">{c.agentEnabled ? "Pedido completo" : "Pedido del cliente"}</span>
                  {!c.agentEnabled && (
                    <span className="cp-brief-tokens">
                      {intentTokens(c.session)
                        .map((t) => t.label)
                        .join(" · ")}
                    </span>
                  )}
                </summary>
                <TripBrief
                  loading={c.flightLoading}
                  onSearch={c.searchFlights}
                  onPrefill={c.setPrefill}
                  onResearch={c.runResearch}
                  researchLoading={c.researchLoading}
                  defaultMarket="US"
                />
              </details>
            ) : (
              entries.length === 0 && (
                <div className="cp-intro">
                  <h2 className="tb-title">Contame el viaje</h2>
                  <p className="tb-lead">
                    Escribí el pedido como te lo dijo el cliente. Lo interpreto, te muestro qué entendí y te propongo la
                    búsqueda; nada se gasta sin que lo apliques.
                  </p>
                  <div className="cp-examples">
                    {EXAMPLES.map((ex) => (
                      <button key={ex} type="button" className="gi-chip" onClick={() => setText(ex)}>
                        {ex}
                      </button>
                    ))}
                  </div>
                </div>
              )
            )}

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
                onAsk={(q) => c.askCopilot(q)}
                busy={c.copilotBusy || c.researchLoading}
              />
            )}

            <ol className="cp-thread" aria-live="polite">
              <AnimatePresence initial={false}>
                {entries.map((e) => (
                  <motion.li
                    key={e.id}
                    layout="position"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={spring.default}
                    title={time(e.at)}
                  >
                    <Entry e={e} c={c} />
                  </motion.li>
                ))}
              </AnimatePresence>
              {c.copilotBusy && !entries.some((x) => x.type === "plan" && x.status === "running") && (
                <li className="cp-thinking">
                  <Orb phase={c.copilotPhase} size={20} />
                </li>
              )}
            </ol>
          </div>

          {/* Qué se le puede preguntar AHORA: depende de lo que el vendedor tiene abierto. */}
          {c.focusedOffer ? (
            <div className="cp-context" aria-label="Preguntas sobre la oferta abierta">
              <span className="cp-context-title">Sobre {offerTag(c.focusedOffer)}</span>
              <div className="gi-chips">
                {offerQuestions(c.focusedOffer).map((q) => (
                  <button
                    key={q.kind}
                    type="button"
                    className="gi-chip"
                    disabled={Boolean(q.unavailable) || c.copilotBusy}
                    title={q.unavailable ?? q.cost}
                    onClick={() => void c.askOffer(q.kind)}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            Boolean(c.research?.champions.length || c.flights.length > 1) && (
              <div className="cp-context" aria-label="Preguntas sugeridas">
                <div className="gi-chips">
                  {["¿Cuál conviene y por qué?", "¿Cuál es la más cómoda?"].map((q) => (
                    <button key={q} type="button" className="gi-chip" disabled={c.copilotBusy} onClick={() => send(q)}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )
          )}

          <form
            className="cp-composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <textarea
              value={text}
              rows={1}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={placeholder}
              aria-label="Escribile al copiloto"
            />
            <button
              type="submit"
              className="ws-send"
              aria-label="Enviar"
              disabled={!text.trim() || c.copilotBusy}
              title={c.copilotBusy ? "El copiloto está respondiendo" : undefined}
            >
              <IconChevronRight size={16} />
            </button>
          </form>
        </div>
      )}
    </aside>
  );
}
