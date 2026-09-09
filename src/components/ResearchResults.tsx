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

import { useState } from "react";
import PriceChart from "./PriceChart";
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
  /** Refinamiento conversacional: el vendedor pide un ajuste y se re-corre el research. */
  onRefine?: (phrase: string) => void;
  /** Hilo de refinamiento (turnos usuario/bot), lo maneja el contenedor. */
  refineThread?: RefineTurn[];
  /** true mientras se re-corre por un refinamiento. */
  refining?: boolean;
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

/** Datos de hotel/total para la tarjeta de campeón (Fase 1). */
interface HotelExtra {
  hotelName: string;
  stars: number | null;
  totalUsd: number | null;
  currencyNote?: string;
}

/** Tarjeta de una combinación (desde el candidato scoreado + su presentación). */
function ComboCard({
  priceUsd,
  deltaUsd,
  display,
  onPick,
  emphasis,
  hotel,
  opportunity,
}: {
  priceUsd: number;
  deltaUsd?: number;
  display?: ResearchDisplay;
  onPick?: (d: ResearchDisplay) => void;
  emphasis?: boolean;
  /** Hotel representativo + total vuelo+hotel (solo campeones, Fase 1). */
  hotel?: HotelExtra | null;
  /** true si el total es una oportunidad vs. los demás (★). */
  opportunity?: boolean;
}) {
  return (
    <div
      style={{
        border: `1px solid ${opportunity ? "var(--accent)" : emphasis ? "var(--accent-border)" : "var(--border)"}`,
        borderRadius: 12,
        padding: "10px 12px",
        background: emphasis ? "var(--surface)" : "var(--surface-2)",
        display: "flex",
        flexDirection: "column",
        gap: 4,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 17, fontWeight: 700, color: "var(--text)" }}>{usd(priceUsd)}</span>
        {typeof deltaUsd === "number" && deltaUsd > 0 && (
          <span style={{ fontSize: 11, color: "var(--warn)" }}>+{usd(deltaUsd)} vs la más barata</span>
        )}
        <span
          className="badge"
          title="Precio vendible verificado"
          style={{ background: "var(--success-soft)", color: "var(--success)" }}
        >
          confirmado
        </span>
        {opportunity && (
          <span
            className="badge"
            title="Precio anormalmente bajo vs. los demás destinos comparados"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            ★ oportunidad
          </span>
        )}
      </div>
      {hotel && (
        <div style={{ fontSize: 12, color: "var(--text-2)" }}>
          {hotel.totalUsd != null ? (
            <>
              <strong style={{ color: "var(--text)" }}>Total vuelo+hotel: {usd(hotel.totalUsd)}</strong>
              {" · "}
            </>
          ) : null}
          🏨 {hotel.hotelName}
          {hotel.stars ? ` (${hotel.stars}★)` : ""}
          {hotel.currencyNote ? ` — ${hotel.currencyNote}` : ""}
        </div>
      )}
      <div style={{ fontSize: 12, color: "var(--text-2)" }}>
        {stopsLabel(display?.stops ?? 0)} · {fmtDur(display?.durationMinutes ?? null)}
        {display?.provider ? ` · ${display.provider}` : ""}
      </div>
      {display?.departureDate && (
        <div style={{ fontSize: 12, color: "var(--text-3)", fontFeatureSettings: '"tnum"' }}>
          {display.origin ? `${display.origin} → ${display.destinationAirport} · ` : ""}
          {display.departureDate}
          {display.returnDate ? ` → ${display.returnDate}` : ""}
          {display.nights ? ` · ${display.nights} noches` : ""}
        </div>
      )}
      {onPick && display && (
        <button type="button" className="sm secondary" onClick={() => onPick(display)} style={{ alignSelf: "flex-start" }}>
          Ver esta combinación
        </button>
      )}
    </div>
  );
}

export default function ResearchResults({ data, loading, onPick, onRefine, refineThread = [], refining = false }: Props) {
  const [refinePhrase, setRefinePhrase] = useState("");

  function submitRefine(phrase?: string) {
    const p = (phrase ?? refinePhrase).trim();
    if (!p || !onRefine || refining) return;
    onRefine(p);
    setRefinePhrase("");
  }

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
          {/* 1) Campeones: el mejor de cada destino, lado a lado. */}
          <div style={{ padding: "0 2px 6px" }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-2)" }}>
              Campeón por destino
            </span>
            <span className="hint" style={{ fontSize: 11, color: "var(--text-3)", marginLeft: 8 }}>
              ordenados por precio (no se mezclan destinos en un solo ranking)
            </span>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 12,
              padding: "0 2px 14px",
            }}
          >
            {champions.map((c: ResearchChampion) => (
              <div key={c.destination} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{c.destination}</div>
                <ComboCard
                  priceUsd={c.scored.candidate.priceUsd}
                  display={c.display}
                  onPick={onPick}
                  emphasis
                  hotel={
                    c.hotel
                      ? {
                          hotelName: c.hotel.hotelName,
                          stars: c.hotel.stars,
                          totalUsd: c.totalUsd ?? null,
                          currencyNote: c.currencyNote,
                        }
                      : null
                  }
                  opportunity={c.opportunity}
                />
              </div>
            ))}
          </div>

          {/* Recurso gráfico: campeones por destino (números reales, fundamenta a la IA). */}
          {champions.length > 1 && (
            <div style={{ padding: "0 2px 14px" }}>
              <PriceChart
                title={champions.some((c) => c.totalUsd != null && c.hotel?.priceUsd != null) ? "Campeón por destino — total vuelo+hotel (USD)" : "Campeón por destino (USD)"}
                items={champions.map((c: ResearchChampion) => ({
                  label: c.destination + (c.opportunity ? " ★" : ""),
                  usd: c.totalUsd ?? c.scored.candidate.priceUsd,
                  note:
                    (c.hotel?.priceUsd != null ? "vuelo+hotel · " : "") +
                    `${(c.display?.stops ?? c.scored.candidate.stops ?? 0) === 0 ? "directo" : `${c.display?.stops ?? c.scored.candidate.stops} esc.`}`,
                }))}
              />
            </div>
          )}

          {/* 2) Por destino: cada uno con su propio ranking (top opciones). */}
          {byDestination.map((d: DestinationRanking) => {
            const top = d.ranking.ranked.slice(0, 3);
            return (
              <div key={d.destination} style={{ borderTop: "1px solid var(--border)", padding: "12px 2px" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{d.destination}</span>
                  <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
                    {d.ranking.consideredCount} opción(es){d.bestOverallUsd != null ? ` · desde ${usd(d.bestOverallUsd)}` : ""}
                  </span>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                    gap: 10,
                  }}
                >
                  {top.map((sc) => (
                    <ComboCard
                      key={sc.candidate.id}
                      priceUsd={sc.candidate.priceUsd}
                      deltaUsd={sc.deltaVsCheapestUsd}
                      display={d.display[sc.candidate.id]}
                      onPick={onPick}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </>
      )}

      {/* Chat con el bot: preguntá qué conviene (la IA analiza) o pedí un ajuste (re-corre).
          Se muestra SIEMPRE (incluso si el ajuste dejó el resultado vacío, para poder aflojar). */}
      {onRefine && (
        <div style={{ borderTop: "1px solid var(--border)", padding: "12px 2px 4px", display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-2)" }}>Preguntá o ajustá con el bot</span>
          {!nothing && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {["¿Qué me conviene?", "¿Cuál recomendás?", "Compará las opciones"].map((q) => (
                <button
                  key={q}
                  type="button"
                  className="chip"
                  onClick={() => submitRefine(q)}
                  disabled={refining}
                  style={{ fontSize: 12, cursor: refining ? "default" : "pointer" }}
                >
                  {q}
                </button>
              ))}
            </div>
          )}
          {refineThread.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {refineThread.map((turn, i) => (
                <div
                  key={i}
                  style={{
                    alignSelf: turn.role === "user" ? "flex-end" : "flex-start",
                    maxWidth: "85%",
                    borderRadius: 12,
                    padding: "6px 10px",
                    fontSize: 13,
                    background: turn.role === "user" ? "var(--accent-soft, var(--surface-2))" : "var(--surface-2)",
                    color: "var(--text)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {turn.text}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              value={refinePhrase}
              onChange={(e) => setRefinePhrase(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submitRefine()}
              placeholder="Ej.: ¿qué me conviene? · bajá a USD 4000 · sin escalas · una semana antes · sumá FCO"
              style={{ flex: 1, minWidth: 220 }}
              aria-label="Preguntá o ajustá para el bot"
              disabled={refining}
            />
            <button type="button" onClick={() => submitRefine()} disabled={refining || !refinePhrase.trim()}>
              {refining ? "Pensando…" : "Enviar"}
            </button>
          </div>
          <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
            Preguntá qué conviene (la IA analiza) o pedí un ajuste: presupuesto, escalas, escalas largas, nocturnos, autoconexión, noches, fechas (± días), sumar/sacar destino.
          </span>
        </div>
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
