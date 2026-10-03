"use client";

/**
 * ResearchRunner — timeline EN VIVO del bot de research (Fase 2, estilo Cowork).
 *
 * Muestra cada movida del `researchDirector` como una tarjeta de "uso de herramienta":
 * qué palanca probó, en qué destino, cuántas confirmadas encontró y el mejor precio
 * hasta ahí, con el presupuesto consumido. Se alimenta de los `ResearchStep` que llegan
 * por SSE. Al terminar, `page.tsx` pinta el resultado final con `ResearchResults`.
 */

import Orb from "@/components/motion/Orb";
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
  const found = steps.reduce((acc, s) => acc + (s.status === "ran" ? s.found : 0), 0);
  const calls = steps.reduce((acc, s) => acc + (s.budget.callsByProvider.ignav ?? 0), 0);

  return (
    <details className="rr" open={streaming || undefined}>
      <summary className="rr-summary">
        <span className="rr-dot" data-live={streaming || undefined} aria-hidden="true" />
        <span className="rr-title">{streaming ? "Investigando" : "Investigación"}</span>
        <span className="rr-meta">
          {steps.length} {steps.length === 1 ? "movida" : "movidas"} · {found} tarifas · {calls} llamadas
          {!streaming && stoppedBy ? ` · ${stoppedByLabel(stoppedBy)}` : ""}
        </span>
        <span className="rr-toggle" aria-hidden="true">Detalle</span>
      </summary>

      {plan && (
        <p className="rr-plan">
          <span className="rr-badge" title={plan.source === "ai" ? "La IA reordenó las estrategias" : "Orden determinista"}>
            {plan.source === "ai" ? "IA dirige" : "determinista"}
          </span>
          {plan.rationale} <span className="rr-muted">({plan.count} movidas)</span>
        </p>
      )}

      <ol className="rr-steps">
        {steps.map((s) => {
          const best = bestOf(s);
          const ran = s.status === "ran";
          return (
            <li key={s.index} className="rr-step" data-ran={ran || undefined}>
              {/* Todo paso que ya está en la lista terminó: corrió o se saltó. Lo que
                  está en curso no llegó todavía — se pinta abajo, en rr-live. */}
              <span className="rr-step-dot" aria-hidden="true" />
              <div className="rr-step-body">
                <div className="rr-step-line">
                  <span className="rr-badge">{LEVER_LABEL[s.lever]}</span>
                  <span className="rr-dest">{s.destination}</span>
                  {ran ? (
                    <span className="rr-muted">
                      {s.found} {s.found === 1 ? "confirmada" : "confirmadas"}
                      {best != null ? ` · mejor ${usd(best)}` : ""}
                    </span>
                  ) : (
                    <span className="rr-skip">saltada: {s.reason}</span>
                  )}
                </div>
                <div className="rr-note">{s.note}</div>
                {s.rationale && <div className="rr-rationale">{s.rationale}</div>}
              </div>
              <span className="rr-cost">
                {s.budget.callsByProvider.ignav ?? 0} llam · {(s.budget.elapsedMs / 1000).toFixed(1)} s
              </span>
            </li>
          );
        })}
        {/* La movida en curso todavía no está en `steps` (entran resueltas): esta
            línea es el único lugar donde el bot se ve trabajando. */}
        {streaming && (
          <li className="rr-live">
            <Orb phase="buscando" size={20} />
            <span>Investigando…</span>
          </li>
        )}
      </ol>

      {/* Micro-resumen de valor: ¿la IA fue más eficiente que el orden fijo? */}
      {!streaming && metric && metric.movesRun > 0 && (
        <div className="rr-metric">
          <span className="rr-metric-title">Valor de la exploración</span>
          <span className="rr-muted">
            {metric.directed ? "IA dirigió" : "orden determinista"} · {metric.movesRun} movidas · {metric.callsSpent} llamadas ·{" "}
            {(metric.elapsedMs / 1000).toFixed(1)} s
          </span>
          <span className={`rr-verdict ${metricVerdictClass(metric)}`}>
            Llegó a la mejor tarifa en <strong>{metric.directedMovesToBest}</strong> movida(s); el orden determinista habría
            necesitado <strong>{metric.deterministicMovesToBest}</strong>. {metricVerdict(metric)}
          </span>
        </div>
      )}
    </details>
  );
}

/** Veredicto corto de la métrica (comparación de eficiencia de orden). */
function metricVerdict(m: DirectorMetric): string {
  if (m.directedMovesToBest < m.deterministicMovesToBest) return "La IA fue más eficiente.";
  if (m.directedMovesToBest > m.deterministicMovesToBest) return "El orden determinista habría sido más eficiente.";
  return "Igual eficiencia que el orden determinista.";
}

function metricVerdictClass(m: DirectorMetric): string {
  if (m.directedMovesToBest < m.deterministicMovesToBest) return "is-good";
  if (m.directedMovesToBest > m.deterministicMovesToBest) return "is-warn";
  return "";
}

function stoppedByLabel(s: "ladder-exhausted" | "plateau" | "budget"): string {
  return s === "plateau"
    ? "meseta (no mejoraba)"
    : s === "budget"
      ? "tope de presupuesto o tiempo"
      : "probó todas las estrategias";
}
