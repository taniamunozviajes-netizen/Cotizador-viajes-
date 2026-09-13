"use client";

/**
 * ResearchResults — resultado del research a lo ancho (Fase 1).
 *
 * Muestra dos vistas honestas:
 *   1) CAMPEONES: el mejor de cada destino, lado a lado (ordenados por precio USD).
 *      NO es un ranking cross-destino (evita el sesgo "gana el destino más barato").
 *   2) POR DESTINO: cada destino con su propio ranking (normalización propia).
 *
 * Todo en USD y SOLO precios confirmados (vendibles verificados). El cálculo es del
 * motor determinista; acá solo se pinta. Clic en una opción → búsqueda real (onPick).
 */

import { Fragment, useState } from "react";
import PriceChart from "./PriceChart";
import { alternativesFor, buildComparison, type WinnerColumn } from "@/lib/quote/comparison";
import type { DestinationRanking, ResearchChampion, ResearchDisplay } from "@/lib/quote/researchPool";
import type { BudgetSnapshot } from "@/lib/quote/researchBudget";
import type { DirectorMetric } from "@/lib/quote/researchDirector";

/** Un turno del hilo de refinamiento (chat). */
export interface RefineTurn {
  role: "user" | "bot";
  text: string;
}

/** Un paso de la traza del research (qué corrió / qué se saltó). */
export interface ResearchTraceStep {
  destination: string;
  status: "ran" | "skipped";
  reason?: string;
  source?: string;
  estimatedCalls: number;
  confirmedFound?: number;
}

/** Respuesta de `POST /api/quote/research` (Fase 1 flat y Fase 2 streaming). */
export interface ResearchResponse {
  byDestination: DestinationRanking[];
  champions: ResearchChampion[];
  destinationsConsidered: number;
  droppedNotConfirmed: number;
  droppedDuplicate: number;
  /** Fase 1 (flat): traza por destino + plan + presupuesto. */
  trace?: ResearchTraceStep[];
  plan?: { destinationsRequested: number; cappedDestinations: boolean };
  budgetSpent?: BudgetSnapshot;
  /** Fase 2 (streaming): causa de parada del director. */
  stoppedBy?: "ladder-exhausted" | "plateau" | "budget";
  /** Fase 3: métrica de valor (directed vs. determinista). */
  metric?: DirectorMetric;
}

interface Props {
  data: ResearchResponse | null;
  loading: boolean;
  /** Clic en una combinación → búsqueda real de esa ruta/fechas. */
  onPick?: (d: ResearchDisplay) => void;
}

function usd(n: number) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

function fmtDur(min: number | null): string {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function stopsLabel(stops: number): string {
  return stops === 0 ? "Directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}

const COLUMN_LABEL: Record<WinnerColumn, string> = {
  total: "más barato",
  flight: "vuelo más barato",
  duration: "más rápido",
  stops: "menos escalas",
  hotel: "mejor hotel",
};

function shortDate(d?: string): string {
  if (!d) return "—";
  const [, m, day] = d.split("-").map(Number);
  const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${day} ${months[m - 1]}`;
}

/**
 * Comparación por destino como TABLA: comparar es alinear columnas. Cada columna marca
 * su ganador; el delta contra el más barato evita restar; las alternativas de cada
 * destino se despliegan como filas anidadas con las mismas columnas.
 */
function ComparisonTable({ data, onPick }: { data: ResearchResponse; onPick?: (d: ResearchDisplay) => void }) {
  const { rows, winners } = buildComparison(data.champions);
  const [open, setOpen] = useState<string | null>(null);
  const win = (col: WinnerColumn, dest: string) => (winners[col] === dest ? "is-win" : "");
  const head = (col: WinnerColumn, label: string, num = true) => (
    <th className={num ? "num" : undefined}>
      {label}
      {winners[col] && <span className="cmp-win-label">{COLUMN_LABEL[col]}</span>}
    </th>
  );
  const anyHotel = rows.some((r) => r.hotelName);
  const best = rows[0];
  const fastest = rows.find((r) => r.destination === winners.duration);

  return (
    <div className="cmp">
      {best && rows.length > 1 && (
        <p className="cmp-summary">
          <b>{best.destination}</b> es el más barato{anyHotel && best.includesHotel ? " con hotel" : ""}
          {best.stops === 0 ? " y directo" : ""}.
          {fastest && fastest.destination !== best.destination && fastest.durationMinutes != null && best.durationMinutes != null && (
            <>
              {" "}
              {fastest.destination} es {fmtDur(best.durationMinutes - fastest.durationMinutes)} más rápido pero cuesta +
              {usd(fastest.deltaUsd)}.
            </>
          )}
        </p>
      )}
      <div className="ws-table-wrap cmp-wrap">
        <table className="ws-table cmp-table">
          <thead>
            <tr>
              <th>Destino</th>
              {head("total", anyHotel ? "Total vuelo + hotel" : "Total")}
              <th className="num">Δ vs mejor</th>
              {head("flight", "Vuelo")}
              {anyHotel && head("hotel", "Hotel", false)}
              {head("stops", "Escalas", false)}
              {head("duration", "Duración ida")}
              <th>Salida</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const champion = data.champions.find((c) => c.destination === r.destination);
              const alts = alternativesFor(r.destination, data.byDestination, champion?.scored.candidate.id);
              const isOpen = open === r.destination;
              return (
                <Fragment key={r.destination}>
                  <tr className={isOpen ? "is-open" : undefined}>
                    <td className="strong">
                      {r.destination}
                      {r.opportunity && <span className="cmp-flag" title="Total anormalmente bajo vs. los demás destinos">oportunidad</span>}
                    </td>
                    <td className={`num strong ${win("total", r.destination)}`}>{usd(r.totalUsd)}</td>
                    <td className="num">{r.deltaUsd > 0 ? `+${usd(r.deltaUsd)}` : "—"}</td>
                    <td className={`num ${win("flight", r.destination)}`}>{usd(r.flightUsd)}</td>
                    {anyHotel && (
                      <td className={win("hotel", r.destination)}>
                        {r.hotelName ? (
                          <>
                            {r.hotelName}
                            {r.hotelStars ? ` · ${r.hotelStars}★` : ""}
                            {r.hotelUsd != null && <span className="cmp-sub"> {usd(r.hotelUsd)}</span>}
                          </>
                        ) : (
                          <span className="cmp-sub">sin hotel</span>
                        )}
                      </td>
                    )}
                    <td className={win("stops", r.destination)}>{stopsLabel(r.stops).toLowerCase()}</td>
                    <td className={`num ${win("duration", r.destination)}`}>{fmtDur(r.durationMinutes)}</td>
                    <td>
                      {shortDate(r.departureDate)}
                      {r.nights ? ` · ${r.nights} n` : ""}
                    </td>
                    <td className="actions">
                      {alts.length > 0 && (
                        <button
                          type="button"
                          className="ws-btn quiet"
                          aria-expanded={isOpen}
                          onClick={() => setOpen(isOpen ? null : r.destination)}
                        >
                          {isOpen ? "Ocultar" : `+${alts.length}`}
                        </button>
                      )}
                      {onPick && r.display && (
                        <button type="button" className="ws-btn" onClick={() => onPick(r.display as ResearchDisplay)}>
                          Ver vuelos
                        </button>
                      )}
                    </td>
                  </tr>
                  {isOpen &&
                    alts.map((alt) => (
                      <tr key={alt.id} className="cmp-alt">
                        <td className="cmp-sub">alternativa</td>
                        <td className="num cmp-sub">—</td>
                        <td className="num">{alt.deltaUsd > 0 ? `+${usd(alt.deltaUsd)}` : "—"}</td>
                        <td className="num">{usd(alt.flightUsd)}</td>
                        {anyHotel && <td />}
                        <td>{stopsLabel(alt.stops).toLowerCase()}</td>
                        <td className="num">{fmtDur(alt.durationMinutes)}</td>
                        <td>
                          {shortDate(alt.display?.departureDate)}
                          {alt.display?.nights ? ` · ${alt.display.nights} n` : ""}
                        </td>
                        <td className="actions">
                          {onPick && alt.display && (
                            <button type="button" className="ws-btn quiet" onClick={() => onPick(alt.display as ResearchDisplay)}>
                              Ver vuelos
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.some((r) => r.note) && <p className="cmp-note">{rows.filter((r) => r.note).map((r) => `${r.destination}: ${r.note}`).join(" · ")}</p>}
      {rows.length > 5 && (
        <PriceChart
          title="Total por destino (USD)"
          items={rows.map((r) => ({ label: r.destination, usd: r.totalUsd, note: stopsLabel(r.stops).toLowerCase() }))}
        />
      )}
    </div>
  );
}

export default function ResearchResults({ data, loading, onPick }: Props) {
  if (loading) {
    return (
      <div className="card pad" style={{ marginBottom: 16 }}>
        <p className="muted" style={{ margin: 0 }}>
          Buscando las mejores combinaciones por destino… (barrido de referencia + verificación vendible)
        </p>
      </div>
    );
  }
  if (!data) return null;

  const { champions, byDestination, trace, plan, budgetSpent, destinationsConsidered } = data;
  const nothing = champions.length === 0;

  return (
    <div className="card flush" style={{ marginBottom: 16 }}>
      <div className="card-head">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h4l3 8 4-16 3 8h4" /></svg>
          <h2>Mejores combinaciones</h2>
          <span className="count">{destinationsConsidered}</span>
        </div>
        <span className="card-head-hint hint">comparación por destino · USD · solo precios confirmados</span>
      </div>

      {nothing ? (
        <p className="muted" style={{ padding: "0 2px 8px" }}>
          No se confirmaron combinaciones vendibles en este research. Probá ampliar la ventana o
          el rango de noches, o revisá los destinos.
        </p>
      ) : (
        <>
          <ComparisonTable data={data} onPick={onPick} />
        </>
      )}

      {/* Traza + presupuesto: transparencia de qué hizo el research (solo Fase 1 flat). */}
      {trace && budgetSpent && plan && (
      <div style={{ borderTop: "1px solid var(--border)", padding: "10px 2px 2px", display: "flex", flexDirection: "column", gap: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
          Qué hizo el research
        </span>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {trace.map((t, i) => (
            <span
              key={`${t.destination}-${i}`}
              className="chip"
              style={{ pointerEvents: "none", fontSize: 11, opacity: t.status === "ran" ? 1 : 0.6 }}
              title={t.reason ?? t.source}
            >
              {t.destination}: {t.status === "ran" ? `${t.confirmedFound ?? 0} confirmadas (${t.source})` : `saltado — ${t.reason}`}
            </span>
          ))}
        </div>
        <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
          Ignav: {budgetSpent.callsByProvider.ignav ?? 0} llamadas · {(budgetSpent.elapsedMs / 1000).toFixed(1)}s
          {budgetSpent.expired ? " · tope de tiempo alcanzado" : ""}
          {plan.cappedDestinations ? ` · destinos recortados a los primeros ${destinationsConsidered} de ${plan.destinationsRequested}` : ""}
        </span>
      </div>
      )}
    </div>
  );
}
