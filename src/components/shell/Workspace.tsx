"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { spring } from "@/lib/ui/motion";
import DiscoveryGrid from "@/components/DiscoveryGrid";
import FlightCalendar from "@/components/FlightCalendar";
import FlightMatrix from "@/components/FlightMatrix";
import FlightResults, { providerLabel } from "@/components/FlightResults";
import RisksDialog from "./RisksDialog";
import type { TripStructure } from "@/lib/flights/tripStructure";
import HotelResults from "@/components/HotelResults";
import ResearchResults from "@/components/ResearchResults";
import ResearchRunner from "@/components/ResearchRunner";
import ScoringPanel from "@/components/ScoringPanel";
import SearchForm from "@/components/SearchForm";
import { IconSearch, IconSpark } from "@/components/icons";
import { GridSkeleton, RowsSkeleton } from "./Skeleton";
import type { SearchController } from "@/app/useSearchController";
import type { WorkspaceMode } from "@/lib/ui/layout";
import { shortDay } from "@/lib/quote/v2/items";
import { flightDates } from "@/lib/quote/package";
import { flightExclusion } from "@/lib/quote/constraints";
import { pendingProposals, type WorkspaceTarget } from "@/lib/copilot/thread";
import type { OriginSearch } from "@/components/PriceOrigin";
import { recommendedPicks } from "@/lib/copilot/workspaceView";
import AgentActivity from "@/components/copilot/AgentActivity";

export type WorkspaceTab = "search" | "destinations" | "dates" | "flights" | "hotels" | "activity";

/**
 * Aviso arriba de Vuelos / Fechas cuando lo que se ve lo buscó el copiloto: qué pedido
 * y cuántos resultados de cada fuente (referencia vs reservable), para comprobarlo.
 */
function AgentViewNote({ c }: { c: SearchController }) {
  const v = c.agentView;
  if (!v) return null;
  const bySource = new Map<string, number>();
  for (const f of c.flights) bySource.set(f.provider, (bySource.get(f.provider) ?? 0) + 1);
  const parts = [...bySource.entries()].map(([p, n]) => `${providerLabel(p)} ${n}`);
  return (
    <div className="ws-agent-note" role="status">
      <IconSpark size={13} />
      <span>
        Lo buscó el copiloto: «{v.request.length > 90 ? `${v.request.slice(0, 90)}…` : v.request}»
        {parts.length > 0 && <> · {parts.join(" · ")}</>}
        {v.loading && <b> · sigue cargando (ITA o la verificación): se suma solo</b>}
      </span>
    </div>
  );
}

interface Props {
  c: SearchController;
  mode: WorkspaceMode;
  /** Pedido externo de mostrar el formulario (clic en los tokens de la barra). */
  searchRequest: number;
  /** Documento para el cliente: en modo `preview` reemplaza a las pestañas. */
  preview?: ReactNode;
  /** Lleva el foco a la caja del copiloto (estados vacíos). */
  onFocusCopilot?: () => void;
}

/** Pestaña que corresponde a los datos que acaban de llegar (la más "adelante" del embudo). */
function tabForData(c: SearchController): WorkspaceTab | null {
  if (c.flights.length > 0 || (c.flightLoading && !c.calendar && !c.discovery && !c.matrix)) return "flights";
  if (c.discovery || c.matrix || c.calendar) return "dates";
  if (c.research || c.researchStreaming) return "destinations";
  if (c.hotels.length > 0) return "hotels";
  return null;
}

/**
 * Workspace central: un mismo espacio con modos, no páginas. Las pestañas siguen el
 * embudo de decisión (Destinos → Fechas → Vuelos → Hoteles) y muestran debajo lo que
 * ya está elegido. "Búsqueda" es el formulario manual.
 *
 * Cambio de pestaña automático: cuando llegan resultados se muestra su pestaña, SALVO
 * que el vendedor haya cambiado de pestaña a mano desde que lanzó esa búsqueda.
 */
export default function Workspace({ c, mode, searchRequest, preview, onFocusCopilot }: Props) {
  const [tab, setTab] = useState<WorkspaceTab>(() => tabForData(c) ?? "search");
  // F7-UI: estructura esperando el acuse de riesgos (null = diálogo cerrado).
  const [pendingStructure, setPendingStructure] = useState<TripStructure | null>(null);
  // Época de búsqueda en la que el vendedor eligió pestaña a mano.
  const touchedEpoch = useRef<number>(-1);

  const dataTab = tabForData(c);
  useEffect(() => {
    if (!dataTab) return;
    if (touchedEpoch.current === c.searchEpoch) return;
    setTab(dataTab);
  }, [dataTab, c.searchEpoch]);

  useEffect(() => {
    if (searchRequest > 0) setTab("search");
  }, [searchRequest]);

  // "Ver en Vuelos" / "Ver en Actividad IA" desde el chat: la pestaña que pide, aunque se haya tocado otra.
  useEffect(() => {
    if (c.viewRequest.n > 0) setTab(c.viewRequest.tab);
  }, [c.viewRequest]);

  function pick(t: WorkspaceTab) {
    touchedEpoch.current = c.searchEpoch;
    setTab(t);
  }

  // La barra de pestañas flota sobre el contenido: con scroll pasa a vidrio (hay
  // contenido detrás); arriba del todo es la misma hoja que el workspace.
  const [stuck, setStuck] = useState(false);

  // Dirección del cambio de pestaña (el contenido entra desde ese lado).
  const ORDER: WorkspaceTab[] = ["search", "destinations", "dates", "flights", "hotels", "activity"];
  const prevTab = useRef<WorkspaceTab>(tab);
  const [dir, setDir] = useState<"left" | "right">("right");
  useEffect(() => {
    if (prevTab.current === tab) return;
    setDir(ORDER.indexOf(tab) >= ORDER.indexOf(prevTab.current) ? "right" : "left");
    prevTab.current = tab;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const runs = c.copilotState.activity ?? [];
  const destCount = c.session.intent.route?.destinations?.length ?? 0;
  const showDestinations = destCount >= 2 || Boolean(c.research) || c.researchStreaming;
  const flight = c.selectedFlight;
  const fd = flight ? flightDates(flight) : null;

  const tabs: { id: WorkspaceTab; label: string; sub: string; hidden?: boolean }[] = [
    { id: "destinations", label: "Destinos", hidden: !showDestinations, sub: c.research ? `${c.research.champions.length} comparados` : c.researchStreaming ? "comparando…" : `${destCount} destinos` },
    {
      id: "dates",
      label: "Fechas",
      sub: fd?.start ? `${shortDay(fd.start)}${fd.nights ? ` · ${fd.nights} n` : ""}` : c.discovery || c.matrix || c.calendar ? "grilla lista" : "—",
    },
    {
      id: "flights",
      label: "Vuelos",
      sub: flight ? `${flight.outbound.carrier} ✓` : c.flights.length ? `${c.flights.length} opciones` : c.flightLoading ? "buscando…" : "—",
    },
    {
      id: "hotels",
      label: "Hoteles",
      sub: c.selectedHotel ? `${c.selectedHotel.hotelName} ✓` : c.hotels.length ? `${c.hotels.length} opciones` : "—",
    },
    {
      id: "activity",
      label: "Actividad IA",
      hidden: !c.agentEnabled,
      sub: runs.some((r) => r.status === "running") ? "en curso…" : runs.length ? `${runs.length} ${runs.length === 1 ? "pedido" : "pedidos"}` : "—",
    },
  ];
  const visibleTabs = tabs.filter((t) => !t.hidden);
  const activeTab = tab === "destinations" && !showDestinations ? "search" : tab;

  const selectedPair = flight?.inbound && fd ? { start: fd.start, end: fd.end } : null;

  // Propuestas del copiloto anotadas en la pestaña a la que apuntan.
  const proposals = pendingProposals(c.session.thread);
  const proposalFor = (target: WorkspaceTarget) => {
    const p = proposals.find((x) => x.target === target);
    if (!p) return null;
    return (
      <div className="ws-proposal" role="note">
        <span aria-hidden="true">✦</span>
        <span className="ws-proposal-body">
          <span className="ws-proposal-title">El copiloto propone: {p.title}</span>
          {p.detail && <span className="ws-proposal-detail">{p.detail}</span>}
        </span>
        <button type="button" className="ws-btn-primary" onClick={() => c.applyProposal(p.id)} disabled={c.busy}>
          Aplicar
        </button>
        <button type="button" className="ws-btn quiet" onClick={() => c.dismissProposal(p.id)}>
          Descartar
        </button>
      </div>
    );
  };

  // Comprobación: qué búsqueda del copiloto trajo cada vuelo y cuáles recomendó.
  const searches = c.copilotState.searches;
  const origins = useMemo(() => {
    const m = new Map<string, OriginSearch>();
    for (const s of searches) for (const r of s.rows) m.set(r.offerId, { searchId: s.id, tool: s.tool, at: s.at, params: s.params });
    return m;
  }, [searches]);
  const agentRunId = c.agentView?.runId;
  const entries = c.session.thread?.entries;
  const recommended = useMemo(() => {
    const m = new Map<string, string>();
    const opt = [...(entries ?? [])].reverse().find((e) => e.type === "options" && e.runId === agentRunId);
    if (opt?.type === "options") for (const p of recommendedPicks(opt.rankings, opt.discarded)) m.set(p.row.offerId, p.label);
    return m;
  }, [entries, agentRunId]);

  // Restricciones de días del cliente: la grilla raya, la lista oculta con aviso.
  const k = c.session.intent.preferences?.constraints;
  const [showExcluded, setShowExcluded] = useState(false);
  const excludedCount = c.flights.filter((f) => flightExclusion(f, k)).length;
  const visibleFlights = showExcluded ? c.flights : c.flights.filter((f) => !flightExclusion(f, k));

  return (
    <main className="ws-pane ws-workspace" data-mode={mode} aria-label="Workspace">
      {preview}
      <div className="ws-tabs-bar glass-l3" data-stuck={stuck || undefined} hidden={Boolean(preview)}>
        <div className="ws-tabs" role="tablist" aria-label="Modo del workspace">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "search"}
            className="ws-tab ws-tab-search"
            onClick={() => pick("search")}
          >
            {activeTab === "search" && <motion.span layoutId="ws-tab-ind" className="ws-tab-ind" transition={spring.snappy} />}
            <IconSearch size={15} />
            <span className="ws-tab-label">Búsqueda</span>
          </button>
          {visibleTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              className="ws-tab"
              onClick={() => pick(t.id)}
            >
              {activeTab === t.id && <motion.span layoutId="ws-tab-ind" className="ws-tab-ind" transition={spring.snappy} />}
              <span className="ws-tab-label">{t.label}</span>
              <span className="ws-tab-sub">{t.sub}</span>
            </button>
          ))}
        </div>
      </div>

      <div
        className="ws-workspace-body"
        data-dir={dir}
        hidden={Boolean(preview)}
        onScroll={(e) => {
          const next = e.currentTarget.scrollTop > 2;
          if (next !== stuck) setStuck(next);
        }}
      >
        {c.error && <div className="error">{c.error}</div>}
        {c.sidecarsDown.length > 0 && (
          <div className="ws-sidecar-warn" role="status">
            <b>{c.sidecarsDown.join(" y ")}: apagado{c.sidecarsDown.length > 1 ? "s" : ""}.</b> Sin{" "}
            {c.sidecarsDown.length > 1 ? "esas fuentes" : "esa fuente"} no hay precios de referencia. Para prender
            {c.sidecarsDown.length > 1 ? "las" : "la"}: doble clic en <code>services/start-sidecars.cmd</code>.{" "}
            <button type="button" className="link-btn" onClick={c.refreshProviders}>
              Volver a comprobar
            </button>
          </div>
        )}
        {c.agentView && (activeTab === "flights" || activeTab === "dates") && <AgentViewNote c={c} />}
        {c.searchInfo && activeTab !== "activity" && <p className="ws-info">{c.searchInfo}</p>}
        {c.resultsStale && (
          <div className="ws-stale" role="status">
            <b>Resultados desactualizados.</b> Son de antes del ajuste ({c.resultsStale}).{" "}
            <button type="button" className="link-btn" onClick={c.searchCurrentIntent} disabled={c.busy}>
              Buscar con el pedido actual
            </button>
          </div>
        )}

        {/* Los paneles quedan MONTADOS y se ocultan: cambiar de pestaña no pierde el
            formulario a medio llenar, los filtros ni el scroll. */}
        <section className="ws-search-panel" role="tabpanel" hidden={activeTab !== "search"}>
          <SearchForm loading={c.flightLoading} onSearch={c.searchFlights} prefill={c.prefill} />
        </section>

        <section role="tabpanel" hidden={activeTab !== "destinations"}>
            {proposalFor("destinations")}
            <ResearchRunner
              steps={c.researchSteps}
              streaming={c.researchStreaming}
              stoppedBy={c.researchStoppedBy}
              plan={c.researchPlan}
              metric={c.research?.metric ?? null}
            />
            <ResearchResults
              data={c.research}
              loading={c.researchLoading && !c.researchStreaming}
              onPick={c.pickResearchCell}
            />
        </section>

        <section role="tabpanel" hidden={activeTab !== "dates"}>
            {proposalFor("dates")}
            {c.calendar && (
              <FlightCalendar
                calendar={c.calendar}
                selectedDate={fd?.start}
                onPick={c.pickCalendarDay}
                excludedDeparture={k?.excludeDepartureWeekdays}
              />
            )}
            {c.discovery && (
              <DiscoveryGrid
                grid={c.discovery}
                selected={selectedPair ? { departureDate: selectedPair.start, returnDate: selectedPair.end } : undefined}
                onPick={c.pickDiscoveryCell}
                excludedDeparture={k?.excludeDepartureWeekdays}
                excludedReturn={k?.excludeReturnWeekdays}
              />
            )}
            {c.matrix && (
              <FlightMatrix
                matrix={c.matrix}
                selected={selectedPair ? { outboundDate: selectedPair.start, returnDate: selectedPair.end } : undefined}
                onPick={c.pickMatrixCell}
                excludedDeparture={k?.excludeDepartureWeekdays}
                excludedReturn={k?.excludeReturnWeekdays}
              />
            )}
            {!c.calendar && !c.discovery && !c.matrix && (c.flightLoading ? (
              <GridSkeleton />
            ) : (
              <div className="ws-empty">
                <p className="ws-empty-title">Todavía no hay grilla de fechas</p>
                <p className="ws-empty-text">
                  Contale al copiloto el viaje con fechas flexibles y te muestra los precios por salida y cantidad de noches.
                </p>
                {onFocusCopilot && (
                  <button type="button" className="ws-btn ws-empty-action" onClick={onFocusCopilot}>
                    <IconSpark size={14} />
                    Hablarle al copiloto
                  </button>
                )}
              </div>
            ))}
        </section>

        <section role="tabpanel" hidden={activeTab !== "flights"}>
            {proposalFor("flights")}
            {c.refLoading && <p className="ws-info">Sumando precios de referencia (Google Flights)… los reservables ya están abajo.</p>}
            {c.flightLoading && c.flights.length === 0 && !c.discovery && !c.calendar && !c.matrix && <RowsSkeleton label="Buscando vuelos" />}
            {!c.flightLoading && c.flightSearched && c.flights.length === 0 && (
              <div className="ws-empty">
                <p className="ws-empty-title">No se encontraron vuelos</p>
                <p className="ws-empty-text">Probá otras fechas u otros aeropuertos; o pedile al copiloto que explore alternativas.</p>
                {onFocusCopilot && (
                  <button type="button" className="ws-btn ws-empty-action" onClick={onFocusCopilot}>
                    Pedir alternativas
                  </button>
                )}
              </div>
            )}
            {!c.flightSearched && !c.flightLoading && (
              <div className="ws-empty">
                <p className="ws-empty-title">Todavía no buscaste vuelos</p>
                <p className="ws-empty-text">Contale el viaje al copiloto o cargá la búsqueda a mano.</p>
                <div className="ws-empty-actions">
                  {onFocusCopilot && (
                    <button type="button" className="ws-btn ws-empty-action" onClick={onFocusCopilot}>
                      <IconSpark size={14} />
                      Hablarle al copiloto
                    </button>
                  )}
                  <button type="button" className="ws-btn quiet ws-empty-action" onClick={() => pick("search")}>
                    Búsqueda manual
                  </button>
                </div>
              </div>
            )}
            {excludedCount > 0 && (
              <p className="ws-excluded-note">
                {showExcluded
                  ? `Mostrando ${excludedCount} ${excludedCount === 1 ? "vuelo que no cumple" : "vuelos que no cumplen"} los días del cliente.`
                  : `${excludedCount} ${excludedCount === 1 ? "vuelo oculto" : "vuelos ocultos"} por los días del cliente.`}
                <button type="button" className="ws-link-btn" onClick={() => setShowExcluded((v) => !v)}>
                  {showExcluded ? "Ocultarlos" : "Mostrar igual"}
                </button>
              </p>
            )}
            <ScoringPanel
              selectedId={c.selectedFlight?.id}
              results={visibleFlights}
              hotel={c.selectedHotel}
              onSelect={c.selectFlight}
              profile={c.session.intent.preferences}
              payingPax={Math.max(1, c.session.pax.adults + c.session.pax.children + c.session.pax.infantsInSeat)}
            />
            <FlightResults
              pax={Math.max(1, c.session.pax.adults + c.session.pax.children + c.session.pax.infantsInSeat)}
              results={visibleFlights}
              selectedId={c.selectedFlight?.id}
              onSelect={c.selectFlight}
              onLoadBookingOptions={c.loadBookingOptions}
              origins={origins}
              recommended={recommended}
              insights={{
                verifyByOffer: c.verifyByOffer,
                marketsByOffer: c.marketsByOffer,
                structuresByOffer: c.structuresByOffer,
                contextByOffer: c.contextByOffer,
                onFocus: (f) => c.setFocusedOffer(f?.id ?? null),
                onAskCopilot: onFocusCopilot,
                // Con riesgos altos o tramo sin verificar, primero el acuse: el
                // reducer rechaza el ítem sin `ackRisks` y lo haría en silencio.
                onPickStructure: (s: TripStructure, needsAck: boolean) => {
                  if (needsAck) setPendingStructure(s);
                  else c.addStructure(s, true);
                },
              }}
            />
        </section>

        <section role="tabpanel" hidden={activeTab !== "activity"}>
          {activeTab === "activity" && (
            <AgentActivity
              runs={runs}
              focusId={c.viewRequest.tab === "activity" ? c.viewRequest.runId : null}
              state={c.copilotState}
              pax={Math.max(1, c.session.pax.adults + c.session.pax.children + c.session.pax.infantsInSeat)}
            />
          )}
        </section>

        <section role="tabpanel" hidden={activeTab !== "hotels"}>
          <HotelResults
            loading={c.hotelLoading}
            rates={c.hotels}
            selectedId={c.selectedHotel?.id}
            defaultMarkup={c.globalMarkup}
            onSearch={c.searchHotels}
            onSelect={c.selectHotel}
            suggested={
              fd?.start && fd.end
                ? { checkIn: fd.start, checkOut: fd.end, guests: Math.max(1, c.session.pax.adults + c.session.pax.children) }
                : null
            }
          />
        </section>
      </div>

      {/* El acuse de riesgos: sin esto, el reducer descartaría el ítem callado. */}
      <RisksDialog
        structure={pendingStructure}
        onCancel={() => setPendingStructure(null)}
        onConfirm={() => {
          if (pendingStructure) c.addStructure(pendingStructure, true);
          setPendingStructure(null);
        }}
      />
    </main>
  );
}
