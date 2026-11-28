"use client";

import { useMemo, useState } from "react";
import { LegDetail, money, providerLabel } from "@/components/FlightResults";
import AirlineLogo from "@/components/AirlineLogo";
import { airlineName } from "@/lib/flights/airline";
import { formatDuration } from "@/lib/flights/format";
import type { FlightResult } from "@/lib/flights/types";
import type { OptionRow, Ranking } from "@/lib/copilot/presentation";
import { recommendedPicks } from "@/lib/copilot/workspaceView";
import { stampLabel } from "@/lib/copilot/activity";
import PriceOrigin, { type OriginSearch } from "@/components/PriceOrigin";

/**
 * Tarjetas de opciones del copiloto (Fase 4, T4.3). En el chat quedan SOLO las 2-3
 * recomendadas (la mejor de cada ranking que consultó el agente: "Escalas más cortas",
 * "Más barato"…); todo lo demás está en la pestaña Vuelos, con los filtros de siempre.
 *
 * Todo número sale del dataset (no lo redacta la IA) y cada precio lleva su fuente:
 * REFERENCIA (ITA/Google: compara, no se vende) o RESERVABLE (Ignav: se vende).
 */

const dayFmt = new Intl.DateTimeFormat("es-AR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });

export function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : dayFmt.format(d).replace(".", "");
}

export function ageLabel(iso: string, nowMs = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const min = Math.max(0, Math.round((nowMs - t) / 60000));
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
}

export function SourceBadge({ source, provider }: { source: OptionRow["source"]; provider: string }) {
  const label = source === "bookable" ? "Reservable" : "Referencia";
  return (
    <span
      className="cp-src"
      data-source={source}
      title={source === "bookable" ? `Tarifa vendible (${providerLabel(provider)})` : `Precio de mercado de ${providerLabel(provider)}: compara, no se vende`}
    >
      {label} · {providerLabel(provider)}
    </span>
  );
}

/**
 * El precio de una tarjeta: el TOTAL del grupo y, con más de un pasajero, el por persona
 * debajo ("US$ 2.100 por persona · 2 pax"). Nunca uno sin decir cuál es.
 */
export function PriceLabel({ totalUsd, perPersonUsd, pax, empty = "s/precio" }: { totalUsd: number | null; perPersonUsd?: number | null; pax?: number; empty?: string }) {
  if (totalUsd === null) return <>{empty}</>;
  if (!pax || pax <= 1 || typeof perPersonUsd !== "number") return <>{money(totalUsd, "USD")}</>;
  return (
    <>
      {money(totalUsd, "USD")} <span className="cp-price-basis">total</span>
      <span className="cp-price-pp">
        {money(perPersonUsd, "USD")} por persona · {pax} pax
      </span>
    </>
  );
}

function layoverText(r: OptionRow): string {
  if (r.stops === 0) return "Directo";
  const parts = r.layovers.map((l) => `${l.airport || "?"} ${l.minutes === null ? "s/d" : formatDuration(l.minutes)}`);
  return `${r.stops} ${r.stops === 1 ? "escala" : "escalas"}${r.returnDate ? " por tramo" : ""} · ${parts.join(" + ")}`;
}

export interface CardActions {
  /** Agregar a la cotización (solo reservables con la oferta guardada). */
  onAdd?: (row: OptionRow) => void;
  onDiscard?: (row: OptionRow) => void;
  /** La oferta cruda (para el detalle de tramos y para poder agregarla). */
  offerOf: (row: OptionRow) => FlightResult | undefined;
  /** El vuelo que ya está en la cotización (resalta la tarjeta). */
  selectedOfferId?: string;
  /** La búsqueda del copiloto que trajo la fila (para "de dónde salió"). */
  originOf?: (row: OptionRow) => OriginSearch | null;
}

export function OptionCard({
  row,
  actions,
  compared,
  onToggleCompare,
}: {
  row: OptionRow;
  actions: CardActions;
  compared?: boolean;
  onToggleCompare?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const offer = actions.offerOf(row);
  const inQuote = offer && actions.selectedOfferId === offer.id;
  const canAdd = row.source === "bookable" && !!offer && !inQuote;
  const addTitle =
    row.source !== "bookable"
      ? "Es un precio de referencia: no se vende. Buscá la tarifa reservable."
      : !offer
        ? "La oferta no quedó guardada: volvé a buscarla."
        : inQuote
          ? "Ya está en la cotización"
          : "Agregar a la opción activa de la cotización";
  return (
    <article className="cp-card" data-source={row.source} data-in-quote={inQuote || undefined} aria-label={`${row.route} ${row.departureDate}`}>
      <header className="cp-card-head">
        <span className="cp-card-price">
          <PriceLabel totalUsd={row.priceUsd} perPersonUsd={row.perPersonUsd} pax={row.pax} />
        </span>
        <SourceBadge source={row.source} provider={row.provider} />
      </header>
      <div className="cp-card-line">
        <strong>{dayLabel(row.departureDate)}</strong> · {row.departureTime}–{row.arrivalTime}
        {row.durationMinutes !== null ? ` · ${formatDuration(row.durationMinutes)}` : ""}
      </div>
      <div className="cp-card-line" data-direct={row.stops === 0 || undefined}>
        {layoverText(row)}
      </div>
      <div className="cp-card-meta">
        {row.carriers[0] && <AirlineLogo carrier={row.carriers[0]} size={18} className="u-inline-logo" />}
        {row.route.replace("-", " → ")} · {row.carriers.map((c) => airlineName(c)).join(" / ") || "?"}
        {row.checkedBags ? ` · ${row.checkedBags} valija` : ""}
      </div>
      {row.twin && row.twin.priceUsd !== null && (
        <div className="cp-card-twin" data-source={row.twin.source}>
          {row.twin.source === "bookable" ? "Confirmado en " : "Referencia "}
          {providerLabel(row.twin.provider)}: <PriceLabel totalUsd={row.twin.priceUsd} perPersonUsd={row.twin.perPersonUsd} pax={row.pax} />{" "}
          ({row.twin.source === "bookable" ? "reservable" : "referencia"})
        </div>
      )}
      <div className="cp-card-id" title={row.pricedAt ? `Consultado ${stampLabel(row.pricedAt)}` : undefined}>
        {row.id}
        {row.pricedAt ? ` · consultado ${stampLabel(row.pricedAt)} (${ageLabel(row.pricedAt)})` : ""}
      </div>
      {open && (
        <div className="cp-card-detail">
          {offer && <LegDetail leg={offer.outbound} title="Ida" />}
          {offer?.inbound && <LegDetail leg={offer.inbound} title="Vuelta" />}
          <PriceOrigin
            provider={row.provider}
            source={row.source}
            at={row.pricedAt}
            provenance={offer?.provenance}
            search={actions.originOf?.(row) ?? null}
            twin={row.twin ? { provider: row.twin.provider, source: row.twin.source, priceUsd: row.twin.priceUsd, at: row.twin.at } : null}
          />
        </div>
      )}
      <div className="cp-card-actions">
        {onToggleCompare && (
          <button type="button" className="cp-mini" aria-pressed={compared} onClick={onToggleCompare}>
            Comparar
          </button>
        )}
        <button type="button" className="cp-mini" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Ocultar" : "Detalle y origen"}
        </button>
        {actions.onDiscard && (
          <button type="button" className="cp-mini" onClick={() => actions.onDiscard?.(row)}>
            Descartar
          </button>
        )}
        {actions.onAdd && (
          <button type="button" className="ws-btn-primary cp-mini-primary" disabled={!canAdd} title={addTitle} onClick={() => actions.onAdd?.(row)}>
            {inQuote ? "En la cotización" : "Agregar"}
          </button>
        )}
      </div>
    </article>
  );
}

/** Comparación lado a lado (gratis: sale del dataset). La diferencia es contra el más barato DE SU FUENTE. */
function CompareTable({ rows, onClose }: { rows: OptionRow[]; onClose: () => void }) {
  const minBySource = new Map<string, number>();
  for (const r of rows) if (r.priceUsd !== null) minBySource.set(r.source, Math.min(minBySource.get(r.source) ?? Infinity, r.priceUsd));
  return (
    <div className="cp-compare" role="region" aria-label="Comparación">
      <div className="cp-compare-head">
        <span>Comparando {rows.length}</span>
        <button type="button" className="cp-mini" onClick={onClose}>
          Cerrar
        </button>
      </div>
      <div className="cp-compare-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Opción</th>
              <th scope="col">Precio</th>
              <th scope="col">Δ misma fuente</th>
              <th scope="col">Escalas</th>
              <th scope="col">Duración</th>
              <th scope="col">Sale</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const min = minBySource.get(r.source);
              const delta = r.priceUsd !== null && min !== undefined ? r.priceUsd - min : null;
              return (
                <tr key={r.id}>
                  <th scope="row">
                    <span className="cp-card-id">{r.id}</span>
                    <SourceBadge source={r.source} provider={r.provider} />
                  </th>
                  <td>
                    <PriceLabel totalUsd={r.priceUsd} perPersonUsd={r.perPersonUsd} pax={r.pax} empty="—" />
                  </td>
                  <td>{delta === null ? "—" : delta === 0 ? "el más barato" : `+${money(delta, "USD")}`}</td>
                  <td>{layoverText(r)}</td>
                  <td>{formatDuration(r.durationMinutes)}</td>
                  <td>
                    {dayLabel(r.departureDate)} {r.departureTime}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function OptionCards({
  rankings,
  discarded,
  actions,
  onViewAll,
  totalInTab,
}: {
  rankings: Ranking[];
  discarded: string[];
  actions: CardActions;
  /** "Ver en Vuelos": lleva a la pestaña con todos los resultados. */
  onViewAll?: () => void;
  /** Cuántas opciones hay en la pestaña Vuelos. */
  totalInTab?: number;
}) {
  const [compare, setCompare] = useState<string[]>([]);
  const picks = useMemo(() => recommendedPicks(rankings, discarded), [rankings, discarded]);
  const byId = new Map(picks.map((p) => [p.row.id, p.row]));
  const compared = compare.map((id) => byId.get(id)).filter((r): r is OptionRow => !!r);
  const toggle = (id: string) => setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-4)));
  const viewAll = onViewAll && (
    <button type="button" className="ws-btn cp-view-all" onClick={onViewAll}>
      {totalInTab && totalInTab > picks.length ? `Ver las ${totalInTab} opciones en Vuelos` : "Ver en Vuelos"}
    </button>
  );
  if (!picks.length) return <p className="cp-system">Descartaste todas las opciones de esta respuesta. {viewAll}</p>;
  return (
    <div className="cp-options">
      <div className="cp-rankings" data-count={picks.length}>
        {picks.map(({ label, row }) => (
          <section key={row.id} className="cp-ranking" aria-label={label}>
            <h3 className="cp-ranking-title">{label}</h3>
            <OptionCard row={row} actions={actions} compared={compare.includes(row.id)} onToggleCompare={picks.length > 1 ? () => toggle(row.id) : undefined} />
          </section>
        ))}
      </div>
      {compared.length >= 2 && <CompareTable rows={compared} onClose={() => setCompare([])} />}
      {compared.length === 1 && <p className="cp-hint">Elegí otra tarjeta para comparar.</p>}
      {viewAll}
    </div>
  );
}
