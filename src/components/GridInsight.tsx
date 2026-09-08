"use client";

/**
 * GridInsight — IA + escalada sobre la GRILLA de un destino (flujo barato).
 *
 * "Punto medio": con un solo destino mostramos la grilla determinista (barata) y acá
 * abajo va (1) la IA que recomienda qué combinación (salida × noches) conviene —
 * on-demand, para no gastar en cada búsqueda — y (2) el botón "Profundizar con el
 * bot", que ESCALA al research (explora fechas/aeropuertos alternativos + su chat IA)
 * sobre ese mismo destino. Así hay IA en los dos flujos: acá recomienda, allá conversa.
 *
 * La guarda anti-alucinación vive en el server (/api/ai/explain-grid): la IA solo cita
 * números del FactSheet de la grilla. La grilla NO cambia sola; para ajustar hay que
 * profundizar con el bot (que sí re-corre).
 */

import { useState } from "react";
import type { DiscoveryGrid } from "@/lib/flights/discovery";
import type { GridOption } from "@/lib/ai/explainGrid";

interface Turn {
  role: "user" | "bot";
  text: string;
}

interface Props {
  grid: DiscoveryGrid;
  /** Código de destino (para el FactSheet de la IA). */
  destination: string;
  /** Escala al research/bot sobre este destino. */
  onDeepen: () => void;
  /** true mientras arranca/corre el bot (deshabilita el botón). */
  deepenLoading?: boolean;
}

/** Valor USD comparable de una celda (mismo criterio que el motor). */
function usdOf(c: { price: number | null; priceUsd?: number | null; currency: string | null }): number | null {
  if (typeof c.priceUsd === "number") return c.priceUsd;
  if (c.price === null) return null;
  const cur = (c.currency || "").trim().toUpperCase();
  return cur === "" || cur === "USD" ? c.price : null;
}

/** Extrae las N combinaciones más baratas de la grilla como opciones para la IA. */
function topOptions(grid: DiscoveryGrid, n = 8): GridOption[] {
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

export default function GridInsight({ grid, destination, onDeepen, deepenLoading = false }: Props) {
  const [thread, setThread] = useState<Turn[]>([]);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);

  const options = topOptions(grid);
  if (options.length === 0) return null; // grilla sin precios → nada que analizar

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setThread((prev) => [...prev, { role: "user", text: q }]);
    setPhrase("");
    setBusy(true);
    try {
      const res = await fetch("/api/ai/explain-grid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destination, options, question: q }),
      });
      const d = await res.json();
      if (res.ok && typeof d.text === "string") setThread((prev) => [...prev, { role: "bot", text: d.text }]);
      else throw new Error("bad");
    } catch {
      setThread((prev) => [...prev, { role: "bot", text: "No pude analizarlo ahora. Probá de nuevo." }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card pad" style={{ marginBottom: 16, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
          Analizá {destination} con la IA
        </span>
        <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
          recomienda sobre esta grilla · para explorar fechas y aeropuertos, profundizá con el bot
        </span>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          onClick={onDeepen}
          disabled={deepenLoading}
          title="Corre el bot: explora ampliar fechas y aeropuertos alternativos, y compara con IA (más llamadas a Ignav)."
        >
          {deepenLoading ? "Profundizando…" : "🤖 Profundizar con el bot"}
        </button>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {["¿Qué me conviene?", "¿La fecha más barata?", "¿Conviene estirar noches?"].map((q) => (
          <button
            key={q}
            type="button"
            className="chip"
            onClick={() => ask(q)}
            disabled={busy}
            style={{ fontSize: 12, cursor: busy ? "default" : "pointer" }}
          >
            {q}
          </button>
        ))}
      </div>

      {thread.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {thread.map((t, i) => (
            <div
              key={i}
              style={{
                alignSelf: t.role === "user" ? "flex-end" : "flex-start",
                maxWidth: "85%",
                borderRadius: 12,
                padding: "6px 10px",
                fontSize: 13,
                lineHeight: 1.5,
                background: t.role === "user" ? "var(--accent-soft, var(--surface-2))" : "var(--surface-2)",
                color: "var(--text)",
                border: "1px solid var(--border)",
              }}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          type="text"
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && ask(phrase)}
          placeholder="Preguntale a la IA sobre esta grilla (ej.: ¿qué me conviene?)"
          style={{ flex: 1, minWidth: 220 }}
          aria-label="Preguntá a la IA sobre la grilla"
          disabled={busy}
        />
        <button type="button" onClick={() => ask(phrase)} disabled={busy || !phrase.trim()}>
          {busy ? "Pensando…" : "Preguntar"}
        </button>
      </div>
    </div>
  );
}
