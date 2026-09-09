"use client";

/**
 * ResearchRunner — timeline EN VIVO del bot de research (Fase 2, estilo Cowork).
 *
 * Muestra cada movida del `researchDirector` como una tarjeta de "uso de herramienta":
 * qué palanca probó, en qué destino, cuántas confirmadas encontró y el mejor precio
 * hasta ahí, con el presupuesto consumido. Se alimenta de los `ResearchStep` que llegan
 * por SSE. Al terminar, `page.tsx` pinta el resultado final con `ResearchResults`.
 */

import type { ResearchStep, ResearchLever, DirectorPlan, DirectorMetric } from "@/lib/quote/researchDirector";

const LEVER_LABEL: Record<ResearchLever, string> = {
  baseline: "Baseline",
  "pos-sweep": "Punto de venta",
  "widen-dates": "Ampliar fechas",
  "alt-airports": "Aeropuertos alt.",
  "relax-filters": "Aflojar filtros",
};

interface Props {
  steps: ResearchStep[];
  streaming: boolean;
  stoppedBy?: "ladder-exhausted" | "plateau" | "budget" | null;
  /** Fase 3: decisión de la IA (si dirigió la exploración). */
  plan?: DirectorPlan | null;
  /** Fase 3: métrica de valor (directed vs. determinista) al terminar. */
  metric?: DirectorMetric | null;
}

function usd(n: number) {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

function bestOf(step: ResearchStep): number | null {
  const vals = Object.values(step.bestUsdByDestination ?? {});
  return vals.length ? Math.min(...vals) : null;
}

export default function ResearchRunner({ steps, streaming, stoppedBy, plan, metric }: Props) {
  if (!streaming && steps.length === 0 && !plan) return null;

  return (
    <div className="card flush" style={{ marginBottom: 16 }}>
      <div className="card-head">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
          <h2>Bot de research</h2>
          <span className="count">{steps.length}</span>
        </div>
        <span className="card-head-hint hint">
          {streaming ? "probando estrategias en vivo…" : stoppedBy ? `terminado — ${stoppedByLabel(stoppedBy)}` : "terminado"}
        </span>
      </div>

      {/* Fase 3: plan del cerebro híbrido (la IA reordenó/podó las estrategias). */}
      {plan && (
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "flex-start",
            border: "1px solid var(--accent-border)",
            borderRadius: 12,
            padding: "8px 12px",
            background: "var(--surface-2)",
            margin: "0 2px 8px",
          }}
        >
          <span className="badge" title={plan.source === "ai" ? "La IA reordenó/podó las estrategias" : "Orden determinista (la IA no dirigió)"}>
            {plan.source === "ai" ? "IA dirige" : "determinista"}
          </span>
          <p style={{ margin: 0, fontSize: 13, color: "var(--text)", lineHeight: 1.5 }}>
            {plan.rationale} <span className="hint" style={{ color: "var(--text-3)" }}>({plan.count} movidas)</span>
          </p>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "2px 2px 4px" }}>
        {steps.map((s) => {
          const best = bestOf(s);
          const ran = s.status === "ran";
          return (
            <div
              key={s.index}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                border: "1px solid var(--border)",
                borderRadius: 12,
                padding: "8px 12px",
                background: ran ? "var(--surface)" : "var(--surface-2)",
                opacity: ran ? 1 : 0.7,
              }}
            >
              <span
                aria-hidden
                style={{
                  marginTop: 3,
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  flexShrink: 0,
                  background: ran ? "var(--success)" : "var(--warn)",
                }}
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="badge">{LEVER_LABEL[s.lever]}</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{s.destination}</span>
                  {ran ? (
                    <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                      {s.found} confirmada(s){best != null ? ` · mejor ${usd(best)}` : ""}
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, color: "var(--warn)" }}>saltado — {s.reason}</span>
                  )}
                </div>
                <div className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>{s.note}</div>
                {s.rationale && (
                  <div style={{ fontSize: 11.5, color: "var(--accent)", fontStyle: "italic" }}>
                    💡 {s.rationale}
                  </div>
                )}
              </div>
              <span className="hint" style={{ fontSize: 11, color: "var(--text-3)", whiteSpace: "nowrap", fontFeatureSettings: '"tnum"' }}>
                {(s.budget.callsByProvider.ignav ?? 0)} llam · {(s.budget.elapsedMs / 1000).toFixed(1)}s
              </span>
            </div>
          );
        })}
        {streaming && (
          <div className="hint" style={{ fontSize: 12, color: "var(--text-3)", padding: "2px 4px" }}>
            Investigando…
          </div>
        )}
      </div>

      {/* Fase 3: micro-resumen de valor (¿la IA fue más eficiente que el orden fijo?). */}
      {!streaming && metric && metric.movesRun > 0 && (
        <div
          style={{
            borderTop: "1px solid var(--border)",
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
            Valor de la exploración
          </span>
          <span style={{ fontSize: 12.5, color: "var(--text-2)" }}>
            {metric.directed ? "IA dirigió" : "orden determinista"} · {metric.movesRun} movidas · {metric.callsSpent} llamadas · {(metric.elapsedMs / 1000).toFixed(1)}s
          </span>
          <span style={{ fontSize: 12, color: metricVerdictColor(metric) }}>
            Llegó a la mejor tarifa en <strong>{metric.directedMovesToBest}</strong> movida(s);
            el orden determinista habría necesitado <strong>{metric.deterministicMovesToBest}</strong>.
            {" "}{metricVerdict(metric)}
          </span>
        </div>
      )}
    </div>
  );
}

/** Veredicto corto de la métrica (comparación de eficiencia de orden). */
function metricVerdict(m: DirectorMetric): string {
  if (m.directedMovesToBest < m.deterministicMovesToBest) return "La IA fue más eficiente.";
  if (m.directedMovesToBest > m.deterministicMovesToBest) return "El orden determinista habría sido más eficiente.";
  return "Igual eficiencia que el orden determinista.";
}

function metricVerdictColor(m: DirectorMetric): string {
  if (m.directedMovesToBest < m.deterministicMovesToBest) return "var(--success)";
  if (m.directedMovesToBest > m.deterministicMovesToBest) return "var(--warn)";
  return "var(--text-3)";
}

function stoppedByLabel(s: "ladder-exhausted" | "plateau" | "budget"): string {
  return s === "plateau"
    ? "meseta (no mejoraba)"
    : s === "budget"
      ? "tope de presupuesto/tiempo"
      : "probó todas las estrategias";
}
