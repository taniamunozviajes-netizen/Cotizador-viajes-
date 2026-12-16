"use client";

import { EMPTY_ORDER, isStale, stableOrder, type StableOrderState } from "@/lib/ui/stableOrder";
import { useEffect, useMemo, useState } from "react";
import type { BookingOption, FlightLeg, FlightResult } from "@/lib/flights/types";
import {
  activeFilterCount,
  availableAirlines,
  defaultFilterState,
  filterAndSortFlights,
  TIME_SLOT_LABELS,
  type FlightFilterState,
  type FlightSortBy,
  type TimeSlot,
} from "@/lib/flights/filter";
import {
  aircraftTypes,
  connectionAirports,
  dateOnly,
  dayOffset,
  flightDateLabel,
  flightFullDateLabel,
  flightNumbers,
  formatDuration,
  layoverMinutes,
  legEndpoints,
  nightsCount,
  stopsLabel,
  timeHM,
} from "@/lib/flights/format";
import AirlineLogo from "./AirlineLogo";
import { airlineName } from "@/lib/flights/airline";
import OfferInsights, { type OfferInsightsProps } from "./OfferInsights";
import type { AsyncState } from "@/lib/ui/offerInsights";
import type { CompareMarketsResult } from "@/lib/flights/compareMarkets";
import type { TripStructure } from "@/lib/flights/tripStructure";
import type { PriceContext } from "@/lib/flights/priceIntelligence";
import type { VerifyOutcome } from "@/lib/flights/verifyParams";
import { bookableTwins, deltaLabel, marketReferences } from "@/lib/flights/marketReference";
import PriceOrigin, { type OriginSearch } from "./PriceOrigin";

export function money(n: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(n);
}

/** Nombre para mostrar del proveedor de un itinerario. */
export function providerLabel(id: string): string {
  switch (id) {
    case "ignav":
      return "Ignav";
    case "liteapi":
      return "LiteAPI";
    case "ola":
      return "OLA Mayorista";
    case "itamx":
      return "ITA Matrix";
    case "gflights":
      return "Google Flights";
    case "apify-gflights":
      return "Google Flights (Apify)";
    case "travelpayouts":
      return "Travelpayouts";
    case "skiplagged":
      return "Skiplagged";
    case "kiwi":
      return "Kiwi MCP";
    default:
      return id;
  }
}

/** Hora de consulta de un precio ("14:32"), en la zona de la agencia. */
function fetchedTime(f: FlightResult): string {
  const iso = f.provenance?.fetchedAt ?? f.fetchedAt;
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
}


/** Detalle segmento por segmento de un tramo (timeline vertical). */
export function LegDetail({ leg, title }: { leg: FlightLeg; title: string }) {
  const depIso = leg.segments[0]?.departsAt ?? "";
  const fullDate = flightFullDateLabel(depIso);
  const totalCrafts = aircraftTypes(leg);
  return (
    <div className="fr-leg-detail">
      <div className="leg-title">
        <strong>{title}</strong>
        {fullDate && <> · <span className="leg-full-date">{fullDate}</span></>}
        {" · "}{formatDuration(leg.durationMinutes)} · {stopsLabel(leg.stops)}
        {totalCrafts && <span className="leg-crafts"> · {totalCrafts}</span>}
      </div>
      {leg.segments.map((s, i) => {
        const nextSeg = leg.segments[i + 1];
        const lay = nextSeg ? layoverMinutes(s, nextSeg) : null;
        const arrPlus = dayOffset(dateOnly(s.departsAt), s.arrivesAt);
        const segKey = `${s.carrier}-${s.flightNumber ?? ""}-${s.from}-${s.to}-${s.departsAt}-${i}`;
        const segDate = flightDateLabel(s.departsAt);
        return (
          <div key={segKey}>
            <div className="seg">
              <div className="times">
                <div>
                  {timeHM(s.departsAt)}
                  {segDate && <span className="seg-date-sub">{segDate}</span>}
                </div>
                <div className="seg-arrive">
                  {timeHM(s.arrivesAt)}
                  {arrPlus > 0 ? <sup> +{arrPlus}</sup> : null}
                </div>
              </div>
              <div className="rail">
                <span className="dot" />
                <span className="line" />
                <span className="dot fill" />
              </div>
              <div className="info">
                <div className="p">
                  <span className="seg-route">{s.from} → {s.to}</span>
                  {" · "}
                  <span className="seg-airline">{airlineName(s.carrier)}</span>
                  {s.flightNumber ? <span className="seg-fn"> ({s.carrier} {s.flightNumber})</span> : ""}
                </div>
                <div className="m">
                  {formatDuration(s.durationMinutes)}
                  {s.aircraft ? ` · ${s.aircraft}` : ""}
                  {s.operatingCarrier && s.operatingCarrier !== s.carrier
                    ? ` · op. ${airlineName(s.operatingCarrier)}`
                    : ""}
                </div>
              </div>
            </div>
            {lay != null && (
              <div className="layover">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--warn)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="8" /><path d="M12 8v4.5l3 1.8" /></svg>
                <span>Escala en {s.to} · espera de {formatDuration(lay)}</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface Props {
  results: FlightResult[];
  selectedId?: string;
  onSelect: (flight: FlightResult) => void;
  onLoadBookingOptions: (flight: FlightResult) => Promise<BookingOption[]>;
  /** Pasajeros que pagan tarifa: el precio del proveedor es el total para todos. */
  pax?: number;
  /** Búsqueda del copiloto que trajo cada vuelo (por id): va en "de dónde salió". */
  origins?: Map<string, OriginSearch>;
  /** Vuelos que recomendó el copiloto (id → por qué: "Más barato"…). */
  recommended?: Map<string, string>;
  /** F7-UI: las cuatro consultas sobre una oferta. Sin esto, la fila no las ofrece. */
  insights?: Omit<OfferInsightsProps, "verify" | "markets" | "structures" | "priceContext"> & {
    /** La oferta abierta (o null al cerrarla): el copiloto la toma como contexto. */
    onFocus?: (flight: FlightResult | null) => void;
    verifyByOffer: Record<string, AsyncState<VerifyOutcome>>;
    marketsByOffer: Record<string, AsyncState<CompareMarketsResult>>;
    structuresByOffer: Record<string, AsyncState<TripStructure[]>>;
    contextByOffer: Record<string, AsyncState<PriceContext>>;
  };
}

export default function FlightResults({
  results,
  selectedId,
  onSelect,
  onLoadBookingOptions,
  pax = 1,
  insights,
  origins,
  recommended,
}: Props) {
  const [filters, setFilters] = useState<FlightFilterState>(defaultFilterState);
  const [showMore, setShowMore] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [bookings, setBookings] = useState<
    Record<string, { state: "loading" | "done" | "error"; options?: BookingOption[] }>
  >({});

  const airlines = useMemo(() => availableAirlines(results), [results]);
  // Referencia de mercado de cada vendible (mismo itinerario en ITA / Google Flights).
  const refs = useMemo(() => marketReferences(results), [results]);
  // Y al revés: la tarifa reservable de cada precio de referencia (si se confirmó en Ignav).
  const twins = useMemo(() => bookableTwins(results), [results]);
  const sorted = useMemo(() => filterAndSortFlights(results, filters), [results, filters]);

  // Orden estable: con el puntero o el foco dentro de la lista nada cambia de lugar
  // (los precios de referencia llegan después y reordenarían bajo el cursor). Lo nuevo
  // queda al final con "N nuevos · Reordenar".
  const [frozen, setFrozen] = useState(false);
  const [ordered, setOrdered] = useState<StableOrderState>(EMPTY_ORDER);
  const sortedKey = sorted.map((f) => f.id).join("|");
  useEffect(() => {
    setOrdered((prev) => stableOrder(prev, sorted.map((f) => f.id), frozen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedKey, frozen]);
  const shown = useMemo(() => {
    if (!frozen) return sorted;
    const byId = new Map(sorted.map((f) => [f.id, f]));
    const list = ordered.order.map((id) => byId.get(id)).filter((f): f is FlightResult => Boolean(f));
    return list.length === sorted.length ? list : sorted;
  }, [frozen, sorted, ordered]);
  const pendingNew = frozen ? ordered.pending.length : 0;
  const outOfOrder = frozen && isStale(ordered, sorted.map((f) => f.id));
  const cheapestId = useMemo(() => {
    let best: FlightResult | null = null;
    for (const f of shown) if (!best || f.price < best.price) best = f;
    return best?.id;
  }, [shown]);

  function setFilter<K extends keyof FlightFilterState>(k: K, v: FlightFilterState[K]) {
    setFilters((f) => ({ ...f, [k]: v }));
  }

  function toggleAirline(name: string) {
    setFilters((f) => ({
      ...f,
      airlines: f.airlines.includes(name)
        ? f.airlines.filter((a) => a !== name)
        : [...f.airlines, name],
    }));
  }

  function toggleSlot(kind: "departureSlots" | "arrivalSlots", slot: TimeSlot) {
    setFilters((f) => ({
      ...f,
      [kind]: f[kind].includes(slot)
        ? f[kind].filter((s) => s !== slot)
        : [...f[kind], slot],
    }));
  }

  const activeCount = activeFilterCount(filters);

  // Capacidades del set de resultados: qué toggles tiene sentido mostrar.
  const caps = useMemo(() => {
    let hasReference = false;
    let hasSelfTransfer = false;
    let hasBags = false;
    for (const r of results) {
      if (!r.bookable) hasReference = true;
      if (r.requiresSelfTransfer) hasSelfTransfer = true;
      if (r.bags?.carryOn || r.bags?.checked) hasBags = true;
    }
    return { hasReference, hasSelfTransfer, hasBags };
  }, [results]);

  const SLOTS: TimeSlot[] = ["early", "morning", "afternoon", "evening"];

  /** ¿Este itinerario resuelve links de reserva on-demand? Ignav (reservable) y
   * Google Flights (referencia: links reales de OTA en round-trip). */
  function resolvesBooking(flight: FlightResult): boolean {
    return flight.bookable || flight.provider === "gflights";
  }

  async function expand(flight: FlightResult) {
    const next = expandedId === flight.id ? null : flight.id;
    setExpandedId(next);
    insights?.onFocus?.(next ? flight : null);
    if (next && resolvesBooking(flight) && !bookings[flight.id]) {
      setBookings((b) => ({ ...b, [flight.id]: { state: "loading" } }));
      try {
        const options = await onLoadBookingOptions(flight);
        setBookings((b) => ({ ...b, [flight.id]: { state: "done", options } }));
      } catch {
        setBookings((b) => ({ ...b, [flight.id]: { state: "error" } }));
      }
    }
  }

  if (!results.length) return null;

  return (
    <div className="card flush">
      <div className="card-head">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 15.5 20 9l-1.2 3.6-4.3 1.6-2.2 4.9-1.4-3.9" /><path d="M4 19.5h16" /></svg>
          <h2>Vuelos</h2>
          <span className="count">{shown.length}</span>
        </div>
        <span className="card-head-hint hint">tocá una opción para ver el detalle</span>
      </div>

      {/* Filtros y orden (client-side, instantáneo) */}
      <div className="filters">
        {/* Fila primaria */}
        <div className="filters-row">
          <div className="fld">
            <label htmlFor="filter-max-stops">Escalas</label>
            <select
              id="filter-max-stops"
              value={filters.maxStops ?? "any"}
              onChange={(e) =>
                setFilter("maxStops", e.target.value === "any" ? null : Number(e.target.value))
              }
            >
              <option value="any">Cualquiera</option>
              <option value="0">Directo</option>
              <option value="1">Hasta 1</option>
              <option value="2">Hasta 2</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="filter-sort-by">Ordenar por</label>
            <select
              id="filter-sort-by"
              value={filters.sortBy}
              onChange={(e) => setFilter("sortBy", e.target.value as FlightSortBy)}
            >
              <option value="price">Precio</option>
              <option value="duration">Duración</option>
              <option value="departure">Hora de salida</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="filter-sort-order">Sentido</label>
            <select
              id="filter-sort-order"
              value={filters.sortOrder}
              onChange={(e) => setFilter("sortOrder", e.target.value as "asc" | "desc")}
            >
              <option value="asc">Ascendente</option>
              <option value="desc">Descendente</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="filter-max-duration">Duración máx.</label>
            <select
              id="filter-max-duration"
              value={filters.maxDurationMinutes ?? "any"}
              onChange={(e) =>
                setFilter(
                  "maxDurationMinutes",
                  e.target.value === "any" ? null : Number(e.target.value),
                )
              }
            >
              <option value="any">Cualquiera</option>
              <option value="600">≤ 10 h</option>
              <option value="900">≤ 15 h</option>
              <option value="1200">≤ 20 h</option>
              <option value="1800">≤ 30 h</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="filter-max-price">Precio máx.</label>
            <input
              id="filter-max-price"
              type="number"
              min={0}
              placeholder="—"
              value={filters.maxPrice ?? ""}
              onChange={(e) =>
                setFilter("maxPrice", e.target.value === "" ? null : Number(e.target.value))
              }
            />
          </div>
          <div className="filters-actions">
            <button
              type="button"
              className="ws-btn"
              onClick={() => setShowMore((s) => !s)}
            >
              {showMore ? "Menos filtros" : "Más filtros"}
              {activeCount > 0 && <span className="filter-count">{activeCount}</span>}
            </button>
            {activeCount > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => setFilters(defaultFilterState)}
              >
                Limpiar
              </button>
            )}
          </div>
        </div>

        {/* Panel avanzado */}
        {showMore && (
          <div className="filters-more">
            <div className="fgroup">
              <span className="flabel">Horario de salida (ida)</span>
              <div className="chips">
                {SLOTS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`chip ${filters.departureSlots.includes(s) ? "on" : ""}`}
                    onClick={() => toggleSlot("departureSlots", s)}
                  >
                    {TIME_SLOT_LABELS[s]}
                  </button>
                ))}
              </div>
            </div>
            <div className="fgroup">
              <span className="flabel">Horario de llegada (ida)</span>
              <div className="chips">
                {SLOTS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`chip ${filters.arrivalSlots.includes(s) ? "on" : ""}`}
                    onClick={() => toggleSlot("arrivalSlots", s)}
                  >
                    {TIME_SLOT_LABELS[s]}
                  </button>
                ))}
              </div>
            </div>

            {airlines.length > 1 && (
              <div className="fgroup is-full">
                <span className="flabel">Aerolíneas</span>
                <div className="chips">
                  {airlines.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={`chip ${filters.airlines.includes(a) ? "on" : ""}`}
                      onClick={() => toggleAirline(a)}
                    >
                      {airlineName(a)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="fgroup is-full">
              <span className="flabel">Opciones</span>
              <div className="filter-toggles">
                {caps.hasSelfTransfer && (
                  <label className="checkbox-row" htmlFor="filter-no-self-transfer">
                    <input
                      id="filter-no-self-transfer"
                      type="checkbox"
                      checked={filters.noSelfTransfer}
                      onChange={(e) => setFilter("noSelfTransfer", e.target.checked)}
                    />
                    Sin autoconexión
                  </label>
                )}
                {caps.hasBags && (
                  <>
                    <label className="checkbox-row" htmlFor="filter-require-carry-on">
                      <input
                        id="filter-require-carry-on"
                        type="checkbox"
                        checked={filters.requireCarryOn}
                        onChange={(e) => setFilter("requireCarryOn", e.target.checked)}
                      />
                      Con carry-on
                    </label>
                    <label className="checkbox-row" htmlFor="filter-require-checked-bag">
                      <input
                        id="filter-require-checked-bag"
                        type="checkbox"
                        checked={filters.requireCheckedBag}
                        onChange={(e) => setFilter("requireCheckedBag", e.target.checked)}
                      />
                      Con equipaje en bodega
                    </label>
                  </>
                )}
                {caps.hasReference && (
                  <label className="checkbox-row" htmlFor="filter-bookable-only">
                    <input
                      id="filter-bookable-only"
                      type="checkbox"
                      checked={filters.bookableOnly}
                      onChange={(e) => setFilter("bookableOnly", e.target.checked)}
                    />
                    Ver solo reservables
                  </label>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Lista de resultados */}
      {outOfOrder && (
        <div className="fr-reorder" role="status">
          <span>{pendingNew > 0 ? `${pendingNew} ${pendingNew === 1 ? "resultado nuevo" : "resultados nuevos"}` : "Cambió el orden"}</span>
          <button type="button" className="ws-link-btn" onClick={() => setOrdered({ order: sorted.map((f) => f.id), pending: [] })}>
            Reordenar
          </button>
        </div>
      )}
      <div
        className="rows"
        onPointerEnter={() => setFrozen(true)}
        onPointerLeave={() => setFrozen(false)}
        onFocus={() => setFrozen(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFrozen(false);
        }}
      >
        {shown.map((f, idx) => {
          const isSel = f.id === selectedId;
          const isOpen = expandedId === f.id;
          const booking = resolvesBooking(f) ? bookings[f.id] : undefined;
          const out = f.outbound;
          const { from, to } = legEndpoints(out);
          const dep = out.segments[0]?.departsAt ?? "";
          const arr = out.segments[out.segments.length - 1]?.arrivesAt ?? "";
          const conns = connectionAirports(out);
          const outDate = flightDateLabel(dep);
          const outFlightNo = flightNumbers(out);
          const arrPlus = dayOffset(dateOnly(dep), arr);

          const inLeg = f.inbound;
          const inEndpoints = inLeg ? legEndpoints(inLeg) : null;
          const inDep = inLeg?.segments[0]?.departsAt ?? "";
          const inArr = inLeg?.segments[inLeg.segments.length - 1]?.arrivesAt ?? "";
          const inDate = inLeg ? flightDateLabel(inDep) : "";
          const inConns = inLeg ? connectionAirports(inLeg) : [];
          const inFlightNo = inLeg ? flightNumbers(inLeg) : "";
          const inArrPlus = inLeg ? dayOffset(dateOnly(inDep), inArr) : 0;
          const nights = inLeg ? nightsCount(dep, inDep) : null;

          const carrierDisplay = airlineName(out.carrier);
          const retCarrierDisplay = inLeg && inLeg.carrier !== out.carrier ? airlineName(inLeg.carrier) : null;

          return (
            <div key={f.id} className={`row ${isSel ? "selected" : ""}`} style={{ animationDelay: `${idx * 45}ms` }}>
              <div className="row-main flight-main" onClick={() => expand(f)}>
                <AirlineLogo carrier={out.carrier} size={42} className="fr-airline-logo" />
                <div className="u-minw0">
                  <div className="fr-legs">
                    <div className="fr-leg-line">
                      {outDate && <span className="fr-date-badge" title="Fecha de salida">{outDate}</span>}
                      <span className="tnum">
                        {timeHM(dep)} → {timeHM(arr)}
                        {arrPlus > 0 ? <sup className="fr-day-plus">+{arrPlus}</sup> : null}
                      </span>
                      <span className="fr-endpoints">{from} → {to}</span>
                      <span className="fr-stops">
                        {out.stops === 0 ? "Directo" : `${stopsLabel(out.stops)}${conns.length ? ` (${conns.join(", ")})` : ""}`}
                        {" · "}{formatDuration(out.durationMinutes)}
                      </span>
                      {outFlightNo && <span className="fr-flight-no" title="Número de vuelo">{outFlightNo}</span>}
                    </div>

                    {inLeg && (
                      <div className="fr-leg-line is-ret">
                        {inDate && <span className="fr-date-badge is-ret" title="Fecha de regreso">{inDate}</span>}
                        <span className="tnum">
                          {timeHM(inDep)} → {timeHM(inArr)}
                          {inArrPlus > 0 ? <sup className="fr-day-plus">+{inArrPlus}</sup> : null}
                        </span>
                        <span className="fr-endpoints">{inEndpoints?.from} → {inEndpoints?.to}</span>
                        <span className="fr-stops">
                          {inLeg.stops === 0 ? "Directo" : `${stopsLabel(inLeg.stops)}${inConns.length ? ` (${inConns.join(", ")})` : ""}`}
                          {" · "}{formatDuration(inLeg.durationMinutes)}
                        </span>
                        {inFlightNo && <span className="fr-flight-no" title="Número de vuelo">{inFlightNo}</span>}
                      </div>
                    )}
                  </div>

                  <div className="fr-meta-line">
                    <span className="fr-carrier-tag">{carrierDisplay}{retCarrierDisplay ? ` / ${retCarrierDisplay}` : ""}</span>
                    {nights !== null && <span className="fr-pill">{nights} noche{nights === 1 ? "" : "s"}</span>}
                    {f.cabinClass && (
                      <span className="fr-pill">
                        {f.cabinClass === "economy" ? "Económica" : f.cabinClass === "premium_economy" ? "Prem. Economy" : f.cabinClass === "business" ? "Business" : f.cabinClass}
                      </span>
                    )}
                    {f.bags?.checked ? (
                      <span className="fr-pill is-bag" title="Equipaje en bodega incluido">🧳 {f.bags.checked} valija{f.bags.checked > 1 ? "s" : ""}</span>
                    ) : f.bags?.carryOn ? (
                      <span className="fr-pill" title="Solo equipaje de mano">🎒 Carry-on</span>
                    ) : null}
                    <span className="fr-provider-tag">
                      {providerLabel(f.provider)}
                      {fetchedTime(f) ? ` · ${fetchedTime(f)}` : ""}
                    </span>

                    {f.id === cheapestId && <span className="badge cheapest">más barato</span>}
                    {recommended?.get(f.id) && (
                      <span className="badge is-copilot" title="Lo recomendó el copiloto">
                        ✦ {recommended.get(f.id)}
                      </span>
                    )}
                    {f.bookable && (
                      <span className="badge is-bookable" title={`Tarifa vendible de ${providerLabel(f.provider)}`}>
                        reservable
                      </span>
                    )}
                    {f.confidence === "estimated" && (
                      <span
                        className="badge is-warn"
                        title="Precio estimado (referencia). El precio real se confirma al cotizar."
                      >
                        estimado
                      </span>
                    )}
                    {!f.bookable && (
                      <span className="badge" title="Precio de mercado de la fuente de referencia. No se reserva desde acá.">
                        precio de mercado
                      </span>
                    )}
                  </div>

                  {f.requiresSelfTransfer && (
                    <div className="warn u-mt3">⚠ Requiere autoconexión (la gestionás vos)</div>
                  )}
                </div>
                <div className="row-price">
                  <div className="p">{money(f.price, f.currency)}</div>
                  {refs.get(f.id) && (
                    <div className="sub row-ref" data-seller title="Precio de mercado del mismo itinerario en la fuente de referencia">
                      {providerLabel(refs.get(f.id)!.provider)} {money(refs.get(f.id)!.priceUsd, "USD")}
                      {refs.get(f.id)!.delta !== null && ` · ${deltaLabel(refs.get(f.id)!.delta as number)}`}
                    </div>
                  )}
                  {twins.get(f.id) && (
                    <div className="sub row-ref" data-seller title="Tarifa reservable del mismo itinerario">
                      {providerLabel(twins.get(f.id)!.provider)} {money(twins.get(f.id)!.priceUsd, "USD")} reservable
                    </div>
                  )}
                  <div className="sub">
                    {pax > 1 ? `${money(f.price / pax, f.currency)} por persona · ${pax} pax` : "1 pasajero"}
                  </div>
                </div>
                <div className={`chevron ${isOpen ? "open" : ""}`}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9.5l6 6 6-6" /></svg>
                </div>
              </div>

              {isOpen && (
                <div className="row-expanded">
                  <LegDetail leg={f.outbound} title="Ida" />
                  {f.inbound && <LegDetail leg={f.inbound} title="Vuelta" />}

                  {f.bags && (
                    <div className="bags">
                      Equipaje:{" "}
                      {f.bags.carryOn ? `${f.bags.carryOn} de mano` : "sin carry-on"} ·{" "}
                      {f.bags.checked ? `${f.bags.checked} en bodega` : "sin bodega"}
                    </div>
                  )}

                  {f.bookable ? (
                    <div className="u-mt6">
                      <div className="leg-title">Opciones de reserva</div>
                      {!booking || booking.state === "loading" ? (
                        <p className="muted">Buscando opciones…</p>
                      ) : booking.state === "error" ? (
                        <p className="muted">No se pudieron cargar las opciones de reserva.</p>
                      ) : booking.options && booking.options.length > 0 ? (
                        <ul className="booking-list">
                          {booking.options.map((o, i) => (
                            <li key={`${o.url}-${o.providerName}-${i}`}>
                              <a href={o.url} target="_blank" rel="noopener noreferrer">
                                {o.providerName || "Reservar"}
                                {o.fareName ? ` · ${o.fareName}` : ""}
                                {o.price != null
                                  ? ` · ${money(o.price, o.currency ?? f.currency)}`
                                  : ""}{" "}
                                ↗
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="muted">No hay links de reserva disponibles para este vuelo.</p>
                      )}
                    </div>
                  ) : (
                    <div className="u-mt6">
                      <div className="leg-title">Precio de referencia</div>
                      <p className="muted">
                        Precio de mercado obtenido de {providerLabel(f.provider)}.
                        Es comparativo: <strong>no se cotiza al cliente</strong> desde acá (la emisión va por Ignav).
                      </p>

                      {f.provider === "gflights" ? (
                        <div className="u-mt6">
                          <div className="leg-title">Opciones de reserva</div>
                          {!booking || booking.state === "loading" ? (
                            <p className="muted">Buscando opciones de reserva…</p>
                          ) : booking.state === "done" && booking.options && booking.options.length > 0 ? (
                            <ul className="booking-list">
                              {booking.options.map((o, i) => (
                                <li key={`${o.url}-${o.providerName}-${i}`}>
                                  <a href={o.url} target="_blank" rel="noopener noreferrer">
                                    {o.providerName || "Reservar"}
                                    {o.fareName ? ` · ${o.fareName}` : ""}
                                    {o.price != null ? ` · ${money(o.price, o.currency ?? f.currency)}` : ""}{" "}
                                    ↗
                                  </a>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="muted">
                              Sin links directos para este itinerario
                              {f.inbound ? "" : " (Google no los da en one-way)"}.
                              {f.bookingUrl && (
                                <>
                                  {" "}
                                  <a href={f.bookingUrl} target="_blank" rel="noopener noreferrer">
                                    Ver en Google Flights ↗
                                  </a>
                                </>
                              )}
                            </p>
                          )}
                        </div>
                      ) : (
                        f.bookingUrl && (
                          <p>
                            <a href={f.bookingUrl} target="_blank" rel="noopener noreferrer">
                              Ver en {providerLabel(f.provider)} ↗
                            </a>
                          </p>
                        )
                      )}
                    </div>
                  )}

                  <div className="u-mt6" data-seller>
                    <div className="leg-title">De dónde salió</div>
                    <PriceOrigin
                      provider={f.provider}
                      source={f.bookable ? "bookable" : "reference"}
                      at={f.provenance?.fetchedAt ?? f.fetchedAt}
                      provenance={f.provenance}
                      search={origins?.get(f.id) ?? null}
                      twin={
                        twins.get(f.id)
                          ? { provider: twins.get(f.id)!.provider, source: "bookable", priceUsd: twins.get(f.id)!.priceUsd, at: twins.get(f.id)!.at }
                          : refs.get(f.id)
                            ? { provider: refs.get(f.id)!.provider, source: "reference", priceUsd: refs.get(f.id)!.priceUsd, at: refs.get(f.id)!.at }
                            : null
                      }
                    />
                  </div>

                  {insights && (
                    <OfferInsights
                      verify={insights.verifyByOffer[f.id]}
                      markets={insights.marketsByOffer[f.id]}
                      structures={insights.structuresByOffer[f.id]}
                      priceContext={insights.contextByOffer[f.id]}
                      onAskCopilot={insights.onAskCopilot}
                      onPickStructure={insights.onPickStructure}
                    />
                  )}

                  <div className="row-foot">
                    <div className="note">
                      {f.bookable
                        ? "Precio final al cliente · impuestos incluidos"
                        : `Precio de mercado · ${providerLabel(f.provider)}`}
                    </div>
                    <div className="u-grow spacer" />
                    {f.provider === "ola" && f.bookingUrl && (
                      <a
                        href={f.bookingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ws-btn quiet"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Ver en OLA ↗
                      </a>
                    )}
                    {f.bookable ? (
                      <button
                        type="button"
                        className={isSel ? "ws-btn quiet" : "ws-btn"}
                        data-fly={money(f.price, f.currency)}
                        onClick={() => onSelect(f)}
                      >
                        {isSel ? "✓ En la cotización" : "Agregar a la cotización"}
                      </button>
                    ) : (
                      <button type="button" className="ws-btn quiet" disabled title="No reservable">
                        Precio de mercado
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {shown.length === 0 && (
          <p className="muted fr-empty">
            Ningún vuelo cumple los filtros. Ajustá los filtros.
          </p>
        )}
      </div>
    </div>
  );
}
