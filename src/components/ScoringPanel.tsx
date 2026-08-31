"use client";

import { useEffect, useMemo, useState } from "react";
import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import { score } from "@/lib/scoring/engine";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import { candidateFromFlight, candidatesFromFlights, type HotelLeg } from "@/lib/scoring/adapt";
import type { Constraints, ScoredCandidate } from "@/lib/scoring/types";
import { formatDuration, legEndpoints, stopsLabel, timeHM } from "@/lib/flights/format";

type SliderKey = "price" | "duration" | "stops" | "schedule" | "hotel";

/** Criterios con slider. `hotel` solo aparece cuando hay un hotel elegido (paquete). */
const BASE_SLIDERS: { key: SliderKey; label: string }[] = [
  { key: "price", label: "Precio" },
  { key: "duration", label: "Duración" },
  { key: "stops", label: "Escalas" },
  { key: "schedule", label: "Horarios" },
];
const HOTEL_SLIDER: { key: SliderKey; label: string } = { key: "hotel", label: "Hotel" };

function usd(n: number) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

/** Una tarjeta de ranking nombrado (Más barato / Mejor valor / etc.). */
function RankCard({
  title,
  hint,
  sc,
  byId,
  onSelect,
}: {
  title: string;
  hint: string;
  sc: ScoredCandidate | null;
  byId: Map<string, FlightResult>;
  onSelect?: (f: FlightResult) => void;
}) {
  const f = sc ? byId.get(sc.candidate.id) : undefined;
  return (
    <div
      style={{
        border: "1px solid var(--accent-border)",
        borderRadius: 14,
        padding: "12px 14px",
        background: "var(--surface)",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--text)",
          }}
        >
          {title}
        </span>
        {sc?.premium && <span className="badge" title="Supera +25% sobre la más barata">premium</span>}
      </div>
      <div className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>{hint}</div>

      {f && sc ? (
        <>
          <div style={{ fontFeatureSettings: '"tnum"', fontSize: 14, color: "var(--text)" }}>
            {(() => {
              const out = f.outbound;
              const { from, to } = legEndpoints(out);
              const dep = out.segments[0]?.departsAt ?? "";
              const arr = out.segments[out.segments.length - 1]?.arrivesAt ?? "";
              return `${timeHM(dep)} → ${timeHM(arr)} · ${from}→${to}`;
            })()}
          </div>
          <div className="row-meta" style={{ fontSize: 12, color: "var(--text-2)" }}>
            {f.outbound.stops === 0 ? "Directo" : stopsLabel(f.outbound.stops)} ·{" "}
            {formatDuration(f.outbound.durationMinutes)}
            {f.inbound ? " · ida y vuelta" : ""}
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 18, fontWeight: 700, color: "var(--text)" }}>
              {usd(sc.candidate.priceUsd)}
            </span>
            {sc.deltaVsCheapestUsd > 0 && (
              <span style={{ fontSize: 12, color: "var(--warn)" }}>
                +{usd(sc.deltaVsCheapestUsd)} vs la más barata
              </span>
            )}
            <span
              className="badge"
              title={
                sc.candidate.confidence === "confirmed"
                  ? "Precio vendible verificado"
                  : "Precio de referencia (orientativo)"
              }
              style={{
                background: sc.candidate.confidence === "confirmed" ? "var(--success-soft)" : "var(--warn-soft)",
                color: sc.candidate.confidence === "confirmed" ? "var(--success)" : "var(--warn)",
              }}
            >
              {sc.candidate.confidence === "confirmed" ? "confirmado" : "estimado"}
            </span>
          </div>
          {onSelect && f.bookable && (
            <button type="button" className="sm secondary" onClick={() => onSelect(f)}>
              Elegir esta
            </button>
          )}
        </>
      ) : (
        <div className="muted" style={{ fontSize: 12 }}>—</div>
      )}
    </div>
  );
}

interface Props {
  results: FlightResult[];
  /** Hotel elegido (opcional): activa el ranking de PAQUETE (vuelo+hotel en USD). */
  hotel?: HotelRate | null;
  onSelect?: (f: FlightResult) => void;
}

/**
 * Panel de recomendación (Fase F1): rankea los vuelos con el motor DETERMINISTA en
 * USD, con pesos ajustables por slider. Muestra las 4 vistas nombradas (Más barato /
 * Mejor valor / Mejores horarios / Mejor en general). El cálculo es del sistema; acá
 * solo se ajustan prioridades y se ven los resultados.
 */
export default function ScoringPanel({ results, hotel, onSelect }: Props) {
  const [weights, setWeights] = useState({
    price: DEFAULT_WEIGHTS.price,
    duration: DEFAULT_WEIGHTS.duration,
    stops: DEFAULT_WEIGHTS.stops,
    schedule: DEFAULT_WEIGHTS.schedule,
    hotel: DEFAULT_WEIGHTS.hotel,
  });

  const [explanation, setExplanation] = useState<{ text: string; source: string } | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [constraints, setConstraints] = useState<Constraints>({});
  const [brief, setBrief] = useState("");
  const [parsingBrief, setParsingBrief] = useState(false);

  // Se rankea sobre lo VENDIBLE (lo que se puede cotizar); si no hay, sobre todo.
  // Con hotel elegido, cada candidato es un PAQUETE (vuelo+hotel en USD): el precio
  // pasa a ser vuelo+hotel y entra el sub-score de hotel (estrellas/precio).
  const candidates = useMemo(() => {
    const sellable = results.filter((r) => r.bookable);
    const base = sellable.length ? sellable : results;
    if (hotel) {
      const hotelLeg: HotelLeg = { stars: hotel.stars ?? null, priceUsd: hotel.priceUsd ?? null };
      const out = [];
      for (const r of base) {
        const c = candidateFromFlight(r, hotelLeg);
        if (c) out.push(c);
      }
      return out;
    }
    return candidatesFromFlights(base);
  }, [results, hotel]);

  // El peso `hotel` solo cuenta cuando hay hotel (si no, no penaliza a los vuelos solos).
  const scored = useMemo(
    () => score(candidates, { weights: { ...weights, hotel: hotel ? weights.hotel : 0 }, constraints }),
    [candidates, weights, constraints, hotel],
  );

  const byId = useMemo(() => new Map(results.map((r) => [r.id, r])), [results]);

  // La narrativa se invalida cuando cambian pesos, restricciones o resultados.
  useEffect(() => setExplanation(null), [candidates, weights, constraints]);

  /** Interpreta el brief del cliente → aplica pesos + restricciones (Fase F3). */
  async function askBrief() {
    if (!brief.trim()) return;
    setParsingBrief(true);
    try {
      const res = await fetch("/api/ai/parse-brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief }),
      });
      const data = await res.json();
      if (res.ok && data.weights) {
        setWeights({
          price: data.weights.price ?? weights.price,
          duration: data.weights.duration ?? weights.duration,
          stops: data.weights.stops ?? weights.stops,
          schedule: data.weights.schedule ?? weights.schedule,
          hotel: data.weights.hotel ?? weights.hotel,
        });
        setConstraints(data.constraints ?? {});
      }
    } catch {
      // silencioso
    } finally {
      setParsingBrief(false);
    }
  }

  async function askExplanation() {
    setExplaining(true);
    try {
      const res = await fetch("/api/ai/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidates,
          weights: { ...weights, hotel: hotel ? weights.hotel : 0 },
        }),
      });
      const data = await res.json();
      if (res.ok && typeof data.text === "string") {
        setExplanation({ text: data.text, source: data.source ?? "fallback" });
      }
    } catch {
      // silencioso: el vendedor puede reintentar
    } finally {
      setExplaining(false);
    }
  }

  if (results.length < 2) return null;

  return (
    <div className="card flush">
      <div className="card-head">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v20M2 12h20" /><circle cx="12" cy="12" r="9" /></svg>
          <h2>Recomendación</h2>
          <span className="count">{scored.consideredCount}</span>
        </div>
        <span className="card-head-hint hint">ranking en USD · ajustá las prioridades</span>
      </div>

      {/* Brief del cliente → pesos + restricciones (IA que interpreta, F3) */}
      <div style={{ display: "flex", gap: 8, padding: "4px 2px 10px", flexWrap: "wrap" }}>
        <input
          type="text"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && askBrief()}
          placeholder="Pedido del cliente: ej. barato pero sin escalas largas y buenos horarios"
          style={{ flex: 1, minWidth: 220 }}
          aria-label="Pedido del cliente"
        />
        <button type="button" className="sm" onClick={askBrief} disabled={parsingBrief || !brief.trim()}>
          {parsingBrief ? "Interpretando…" : "Interpretar"}
        </button>
      </div>

      {/* Restricciones activas (filtros duros) */}
      {(() => {
        const chips: string[] = [];
        const k = constraints;
        if (typeof k.maxStops === "number")
          chips.push(k.maxStops === 0 ? "directo" : `≤ ${k.maxStops} escalas`);
        if (typeof k.maxLayoverHours === "number") chips.push(`escala ≤ ${k.maxLayoverHours}h`);
        if (typeof k.budgetUsdMax === "number") chips.push(`≤ US$ ${k.budgetUsdMax}`);
        if (k.noSelfTransfer) chips.push("sin autoconexión");
        if (k.noOvernight) chips.push("sin nocturno");
        if (chips.length === 0) return null;
        return (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", padding: "0 2px 12px" }}>
            <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>Filtros:</span>
            {chips.map((c) => (
              <span key={c} className="chip on" style={{ pointerEvents: "none" }}>{c}</span>
            ))}
            <button type="button" className="link" onClick={() => setConstraints({})}>
              Limpiar
            </button>
          </div>
        );
      })()}

      {/* Sliders de pesos */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "10px 18px",
          padding: "4px 2px 14px",
        }}
      >
        {(hotel ? [...BASE_SLIDERS, HOTEL_SLIDER] : BASE_SLIDERS).map((s) => (
          <div key={s.key} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-2)" }}>
              <span>{s.label}</span>
              <span style={{ fontFeatureSettings: '"tnum"', color: "var(--text-3)" }}>{weights[s.key]}</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={weights[s.key]}
              onChange={(e) => setWeights((w) => ({ ...w, [s.key]: Number(e.target.value) }))}
              style={{ accentColor: "var(--accent)", width: "100%" }}
              aria-label={`Peso de ${s.label}`}
            />
          </div>
        ))}
      </div>

      {/* Las 4 vistas nombradas */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 12,
        }}
      >
        <RankCard title="Más barato" hint="Menor precio en USD" sc={scored.cheapest} byId={byId} onSelect={onSelect} />
        <RankCard title="Mejor valor" hint="Mejor relación precio/calidad" sc={scored.bestValue} byId={byId} onSelect={onSelect} />
        <RankCard title="Mejores horarios" hint="Menos escalas y duración" sc={scored.bestSchedule} byId={byId} onSelect={onSelect} />
        <RankCard title="Mejor en general" hint="Según tus prioridades" sc={scored.bestOverall} byId={byId} onSelect={onSelect} />
      </div>

      {/* Explicación en lenguaje natural (IA que narra el cálculo; nunca inventa nº) */}
      <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
        {!explanation ? (
          <button
            type="button"
            className="sm secondary"
            onClick={askExplanation}
            disabled={explaining || scored.consideredCount < 2}
            style={{ alignSelf: "flex-start" }}
          >
            {explaining ? "Analizando…" : "Explicar recomendación"}
          </button>
        ) : (
          <div
            style={{
              border: "1px solid var(--accent-border)",
              borderRadius: 12,
              padding: "10px 12px",
              background: "var(--surface-2)",
              display: "flex",
              gap: 8,
              alignItems: "flex-start",
            }}
          >
            <span
              className="badge"
              title={
                explanation.source === "ai"
                  ? "Redactado por IA sobre los datos del sistema"
                  : "Resumen determinista del sistema"
              }
            >
              {explanation.source === "ai" ? "IA" : "cálculo"}
            </span>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text)", lineHeight: 1.5 }}>
              {explanation.text}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
