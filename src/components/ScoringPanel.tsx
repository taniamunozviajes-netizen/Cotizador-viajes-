"use client";

import { useEffect, useMemo, useState } from "react";
import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import { score } from "@/lib/scoring/engine";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import { candidateFromFlight, candidatesFromFlights, type HotelLeg } from "@/lib/scoring/adapt";
import type { Constraints, PreferenceProfile, ScoredCandidate } from "@/lib/scoring/types";
import { formatDuration, legEndpoints, stopsLabel, timeHM, flightDateLabel } from "@/lib/flights/format";
import AirlineLogo from "./AirlineLogo";
import { airlineName } from "@/lib/flights/airline";

type SliderKey = "price" | "duration" | "stops" | "schedule" | "hotel" | "risk";

/** Criterios con slider. `hotel` solo aparece cuando hay un hotel elegido (paquete). */
const BASE_SLIDERS: { key: SliderKey; label: string }[] = [
  { key: "price", label: "Precio" },
  { key: "duration", label: "Duración" },
  { key: "stops", label: "Escalas" },
  { key: "schedule", label: "Horarios" },
  // F6: solo pesa en candidatos con estructura (dos tickets, tramo sin verificar).
  { key: "risk", label: "Riesgo" },
];
const HOTEL_SLIDER: { key: SliderKey; label: string } = { key: "hotel", label: "Hotel" };

function usd(n: number) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

/** Horarios de ida (y vuelta) de un itinerario con fecha: "Jue 14 Nov · 08:15 → 17:55 · vuelta Dom 24 Nov · 10:00 → 19:30". */
export function scheduleText(f: FlightResult): string {
  const leg = (l: FlightResult["outbound"]) => {
    const d = flightDateLabel(l.segments[0]?.departsAt ?? "");
    const datePrefix = d ? `${d} · ` : "";
    return `${datePrefix}${timeHM(l.segments[0]?.departsAt ?? "")} → ${timeHM(l.segments[l.segments.length - 1]?.arrivesAt ?? "")}`;
  };
  return f.inbound ? `${leg(f.outbound)} · vuelta ${leg(f.inbound)}` : leg(f.outbound);
}

/**
 * Una fila de la recomendación. Si varios rankings nombrados coinciden en el mismo
 * itinerario se muestra UNA fila con todos los títulos (antes eran 4 tarjetas que
 * repetían el mismo vuelo).
 */
function RankRow({
  titles,
  sc,
  f,
  selected,
  onSelect,
}: {
  titles: string[];
  sc: ScoredCandidate;
  f: FlightResult;
  selected: boolean;
  onSelect?: (f: FlightResult) => void;
}) {
  const { from, to } = legEndpoints(f.outbound);
  const estimated = sc.candidate.confidence !== "confirmed";
  return (
    <div className={`rank-row ${selected ? "is-selected" : ""}`}>
      <div className="rank-titles">
        {titles.map((t) => (
          <span key={t} className="rank-title">
            {t}
          </span>
        ))}
        {sc.premium && (
          <span className="rank-flag" title="Supera +25% sobre la más barata">
            premium
          </span>
        )}
      </div>
      <div className="rank-flight">
        <span className="rank-times">{scheduleText(f)}</span>
        <span className="rank-meta">
          <AirlineLogo carrier={f.outbound.carrier} size={18} className="u-inline-logo" />
          {airlineName(f.outbound.carrier)} · {from}→{to} · {f.outbound.stops === 0 ? "directo" : stopsLabel(f.outbound.stops).toLowerCase()} ·{" "}
          {formatDuration(f.outbound.durationMinutes)}
        </span>
      </div>
      <div className="rank-price">
        <span className="rank-amount">
          {estimated ? "~" : ""}
          {usd(sc.candidate.priceUsd)}
        </span>
        {sc.deltaVsCheapestUsd > 0 && <span className="rank-delta">+{usd(sc.deltaVsCheapestUsd)}</span>}
      </div>
      {onSelect && f.bookable ? (
        <button
          type="button"
          className={selected ? "ws-btn" : "ws-btn-primary"}
          data-fly={usd(sc.candidate.priceUsd)}
          onClick={() => onSelect(f)}
          disabled={selected}
        >
          {selected ? "✓ En la cotización" : "Agregar"}
        </button>
      ) : (
        <span className="rank-ref">referencia</span>
      )}
    </div>
  );
}

interface Props {
  results: FlightResult[];
  /** Hotel elegido (opcional): activa el ranking de PAQUETE (vuelo+hotel en USD). */
  hotel?: HotelRate | null;
  onSelect?: (f: FlightResult) => void;
  /** Vuelo que ya está en la cotización (para marcarlo). */
  selectedId?: string;
  /**
   * Perfil inicial (F3): pesos + restricciones que la IA interpretó del brief (en
   * TripBrief). Siembra los sliders/filtros; el humano los sigue overrideando a mano.
   * Cuando cambia (nueva interpretación), re-siembra.
   */
  profile?: PreferenceProfile | null;
  /** Pasajeros que pagan: un presupuesto "por persona" se compara contra el total del grupo. */
  payingPax?: number;
}

/**
 * Panel de recomendación (Fase F1): rankea los vuelos con el motor DETERMINISTA en
 * USD, con pesos ajustables por slider. Muestra las 4 vistas nombradas (Más barato /
 * Mejor valor / Mejores horarios / Mejor en general). El cálculo es del sistema; acá
 * solo se ajustan prioridades y se ven los resultados.
 */
export default function ScoringPanel({ results, hotel, onSelect, profile, selectedId, payingPax = 1 }: Props) {
  const [weights, setWeights] = useState({
    price: profile?.weights.price ?? DEFAULT_WEIGHTS.price,
    duration: profile?.weights.duration ?? DEFAULT_WEIGHTS.duration,
    stops: profile?.weights.stops ?? DEFAULT_WEIGHTS.stops,
    schedule: profile?.weights.schedule ?? DEFAULT_WEIGHTS.schedule,
    hotel: profile?.weights.hotel ?? DEFAULT_WEIGHTS.hotel,
    // F6: solo pesa en candidatos que traen estructura (el motor lo ignora en vuelos sueltos).
    risk: profile?.weights.risk ?? DEFAULT_WEIGHTS.risk,
  });

  const [explanation, setExplanation] = useState<{ text: string; source: string } | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [constraints, setConstraints] = useState<Constraints>(profile?.constraints ?? {});

  // Re-siembra pesos + restricciones cuando la IA reinterpreta el brief (F3). El
  // humano sigue pudiendo overridear con los sliders/filtros después.
  useEffect(() => {
    if (!profile) return;
    setWeights({
      price: profile.weights.price,
      duration: profile.weights.duration,
      stops: profile.weights.stops,
      schedule: profile.weights.schedule,
      hotel: profile.weights.hotel,
      risk: profile.weights.risk,
    });
    setConstraints(profile.constraints ?? {});
  }, [profile]);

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
    () => score(candidates, { weights: { ...weights, hotel: hotel ? weights.hotel : 0 }, constraints }, { payingPax }),
    [candidates, weights, constraints, hotel, payingPax],
  );

  const byId = useMemo(() => new Map(results.map((r) => [r.id, r])), [results]);

  // La narrativa se invalida cuando cambian pesos, restricciones o resultados.
  useEffect(() => setExplanation(null), [candidates, weights, constraints]);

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

  // Rankings nombrados deduplicados por itinerario.
  const named: { title: string; sc: ScoredCandidate | null }[] = [
    { title: "Mejor en general", sc: scored.bestOverall },
    { title: "Más barato", sc: scored.cheapest },
    ...(scored.cheapestWithBaggage && scored.cheapestWithBaggage !== scored.cheapest
      ? [{ title: "Con equipaje", sc: scored.cheapestWithBaggage }]
      : []),
    { title: "Mejor valor", sc: scored.bestValue },
    { title: "Mejores horarios", sc: scored.bestSchedule },
    { title: "Escala más corta", sc: scored.shortestLayover },
  ];
  const rows: { titles: string[]; sc: ScoredCandidate; f: FlightResult }[] = [];
  for (const { title, sc } of named) {
    const f = sc ? byId.get(sc.candidate.id) : undefined;
    if (!sc || !f) continue;
    const existing = rows.find((r) => r.sc.candidate.id === sc.candidate.id);
    if (existing) existing.titles.push(title);
    else rows.push({ titles: [title], sc, f });
  }

  const sliders = hotel ? [...BASE_SLIDERS, HOTEL_SLIDER] : BASE_SLIDERS;
  const k = constraints;
  const filterChips: string[] = [];
  if (typeof k.maxStops === "number") filterChips.push(k.maxStops === 0 ? "directo" : `≤ ${k.maxStops} escalas`);
  if (typeof k.maxLayoverHours === "number") filterChips.push(`escala ≤ ${k.maxLayoverHours} h`);
  if (typeof k.budgetUsdMax === "number") filterChips.push(`≤ ${usd(k.budgetUsdMax)}${k.budgetPer === "person" ? " por persona" : ""}`);
  if (k.noSelfTransfer) filterChips.push("sin autoconexión");
  if (k.noOvernight) filterChips.push("sin nocturno");

  return (
    <section className="rank-panel" aria-label="Recomendación">
      <header className="rank-head">
        <h3>Recomendación</h3>
        <span className="rank-sub">
          {scored.consideredCount} opciones · ranking determinista en USD
          {filterChips.length > 0 && <> · filtros: {filterChips.join(", ")}</>}
        </span>
        {filterChips.length > 0 && (
          <button type="button" className="ws-link-btn" onClick={() => setConstraints({})}>
            Quitar filtros
          </button>
        )}
      </header>

      <div className="rank-rows">
        {rows.map((r) => (
          <RankRow
            key={r.sc.candidate.id}
            titles={r.titles}
            sc={r.sc}
            f={r.f}
            selected={r.f.id === selectedId}
            onSelect={onSelect}
          />
        ))}
      </div>

      {/* Pesos plegados: el resumen muestra cómo rankea sin abrirlo. */}
      <details className="rank-weights">
        <summary>
          Ajustar prioridades
          <span className="rank-weights-sum">
            {sliders.map((sl) => `${sl.label} ${weights[sl.key]}`).join(" · ")}
          </span>
        </summary>
        <div className="rank-weights-grid">
          {sliders.map((sl) => (
            <label key={sl.key} className="rank-weight">
              <span>
                {sl.label} <b>{weights[sl.key]}</b>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={weights[sl.key]}
                onChange={(e) => setWeights((w) => ({ ...w, [sl.key]: Number(e.target.value) }))}
                aria-label={`Peso de ${sl.label}`}
              />
            </label>
          ))}
        </div>
        <p className="rank-note">El cálculo es determinista. La IA no rankea: sembró estos pesos desde el pedido y vos los corregís.</p>
      </details>

      <div className="rank-explain">
        {!explanation ? (
          <button
            type="button"
            className="ws-btn"
            onClick={askExplanation}
            disabled={explaining || scored.consideredCount < 2}
          >
            {explaining ? "Analizando…" : "Explicar la recomendación"}
          </button>
        ) : (
          <p className="rank-explanation">
            <span className="rank-flag">{explanation.source === "ai" ? "IA" : "cálculo"}</span>
            {explanation.text}
          </p>
        )}
      </div>
    </section>
  );
}
