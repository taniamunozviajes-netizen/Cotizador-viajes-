"use client";

/**
 * GridInsight — IA sobre la GRILLA de un destino (flujo barato), con recursos gráficos.
 *
 * La IA acá NO solo recomienda: puede DESPLEGAR el bot. Según lo que pida el vendedor
 * en el chat, la IA (via /api/ai/grid-chat) decide entre responder con los datos de la
 * grilla o desplegar el research (ampliar fechas / aeropuertos alternativos). Por eso
 * ya no hay botón manual "Profundizar con el bot": esa acción la dispara la IA.
 *
 * Además, un GRÁFICO de precios (determinista, de los números reales de la grilla)
 * FUNDAMENTA visualmente lo que la IA explica. La IA razona; el gráfico respalda.
 */

import { useState } from "react";
import type { DiscoveryGrid } from "@/lib/flights/discovery";
import type { GridOption } from "@/lib/ai/explainGrid";
import PriceChart from "./PriceChart";

interface Turn {
  role: "user" | "bot";
  text: string;
}

interface Props {
  grid: DiscoveryGrid;
  /** Código de destino (para el FactSheet de la IA). */
  destination: string;
  /** Ejecuta el despliegue del bot (research) sobre este destino. Lo decide la IA. */
  onDeploy: () => void;
  /** true mientras arranca/corre el bot. */
  deployLoading?: boolean;
}

const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS_SHORT[(m ?? 1) - 1]}`;
}
function stopsLabel(stops: number): string {
  return stops === 0 ? "directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}

/** Valor USD comparable de una celda (mismo criterio que el motor). */
function usdOf(c: { price: number | null; priceUsd?: number | null; currency: string | null }): number | null {
  if (typeof c.priceUsd === "number") return c.priceUsd;
  if (c.price === null) return null;
  const cur = (c.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? c.price : null;
}

/** Extrae las N combinaciones más baratas de la grilla como opciones para la IA/gráfico. */
function topOptions(grid: DiscoveryGrid, n = 6): GridOption[] {
  const priced = grid.cells
    .map((c) => ({ c, usd: usdOf(c) }))
    .filter((x): x is { c: (typeof grid.cells)[number]; usd: number } => typeof x.usd === "number")
    .sort((a, b) => a.usd - b.usd)
    .slice(0, n);
  return priced.map(({ c, usd }) => ({
    departureDate: c.departureDate,
    returnDate: c.returnDate,
    nights: c.nights,
    priceUsd: usd,
    stops: c.stops ?? 0,
    durationMinutes: c.durationMinutes ?? null,
    confidence: c.confidence ?? null,
  }));
}

export default function GridInsight({ grid, destination, onDeploy, deployLoading = false }: Props) {
  const [thread, setThread] = useState<Turn[]>([]);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);

  const options = topOptions(grid);
  const hasOptions = options.length > 0;

  const chartItems = options.map((o) => ({
    label: shortDate(o.departureDate),
    usd: o.priceUsd,
    note: `${o.nights}n · ${stopsLabel(o.stops)}`,
  }));

  // Chips según haya datos: con datos → analizar/explorar; sin datos → recuperar con el bot.
  const chips = hasOptions
    ? ["¿Qué me conviene?", "¿Conviene estirar noches?", "Buscá algo más barato en todo el mes", "Probá otros aeropuertos"]
    : ["Explorá con el bot", "Probá otras fechas", "Probá otros aeropuertos"];

  async function send(message: string) {
    const q = message.trim();
    if (!q || busy || deployLoading) return;
    setThread((prev) => [...prev, { role: "user", text: q }]);
    setPhrase("");
    setBusy(true);
    try {
      const res = await fetch("/api/ai/grid-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destination, options, message: q }),
      });
      const d = await res.json();
      if (!res.ok || typeof d.text !== "string") throw new Error("bad");
      setThread((prev) => [...prev, { role: "bot", text: d.text }]);
      if (d.action === "deploy_bot") onDeploy(); // la IA decidió desplegar el bot
    } catch {
      setThread((prev) => [...prev, { role: "bot", text: "No pude analizarlo ahora. Probá de nuevo." }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gi">
      <div className="gi-head">
        <span className="gi-title">Analizá {destination} con la IA</span>
        <span className="gi-hint">
          {hasOptions
            ? "Recomienda sobre esta grilla y, si hace falta explorar más fechas o aeropuertos, despliega el bot."
            : "La grilla no trajo precios para esta ventana: pedile que explore otras fechas o aeropuertos."}
        </span>
      </div>

      {/* Precios reales de la grilla (fundamentan a la IA). Solo si hay datos. */}
      {hasOptions && <PriceChart items={chartItems} title="Combinaciones más baratas" />}

      <div className="gi-chips">
        {chips.map((q) => (
          <button key={q} type="button" className="gi-chip" onClick={() => send(q)} disabled={busy || deployLoading}>
            {q}
          </button>
        ))}
      </div>

      {thread.length > 0 && (
        <div className="gi-thread">
          {thread.map((t, i) => (
            <div key={i} className="gi-msg" data-role={t.role}>
              {t.text}
            </div>
          ))}
          {deployLoading && <div className="gi-status">Desplegando el bot…</div>}
        </div>
      )}

      <div className="gi-input">
        <input
          type="text"
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send(phrase)}
          placeholder="¿Qué me conviene? · buscá más barato en el mes"
          aria-label="Preguntale a la IA sobre la grilla"
          disabled={busy || deployLoading}
        />
        <button type="button" className="ws-btn" onClick={() => send(phrase)} disabled={busy || deployLoading || !phrase.trim()}>
          {busy ? "Pensando…" : "Preguntar"}
        </button>
      </div>
    </div>
  );
}
