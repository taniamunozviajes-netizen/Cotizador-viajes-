"use client";

import { useEffect, useRef } from "react";
import { sourceLabel, stampLabel, stepLine, type ActivityStep, type TurnActivity } from "@/lib/copilot/activity";

/**
 * Lo que hizo el copiloto en cada pedido (pestaña "Actividad IA" y desplegable "qué
 * hice" del chat): qué entendió, cada herramienta con sus parámetros legibles y lo que
 * trajo cada fuente, errores y tiempos, las consultas sobre el dataset, por qué
 * recomendó y cuánto costó (IA + proveedores). Todo sale del registro determinista del
 * orquestador: nada lo redacta la IA.
 */

const usd = (n: number | null | undefined, digits = 0) =>
  typeof n === "number" ? `US$ ${n.toLocaleString("es-AR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : "—";
const secs = (ms: number | null | undefined) => (typeof ms === "number" ? `${(ms / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} s` : "—");

const STATUS_LABEL: Record<ActivityStep["status"], string> = {
  running: "en curso",
  ok: "listo",
  error: "falló",
  timeout: "se cortó por tiempo",
  blocked: "frenado por el tope",
};

const RUN_LABEL: Record<TurnActivity["status"], string> = {
  running: "en curso",
  done: "respondido",
  blocked: "esperando tu OK (tope)",
  error: "con error",
  stopped: "detenido",
};

function Step({ s }: { s: ActivityStep }) {
  const sources = Object.entries(s.bySource ?? {});
  return (
    <li className="act-step" data-status={s.status}>
      <div className="act-step-head">
        <span className="act-step-label">{s.label}</span>
        <span className="act-step-meta">
          {STATUS_LABEL[s.status]}
          {s.ms !== null ? ` · ${secs(s.ms)}` : ""}
          {s.costUsd > 0 ? ` · ${usd(s.costUsd, 3)}` : s.estimateUsd > 0 && s.status === "blocked" ? ` · ≈ ${usd(s.estimateUsd, 3)}` : ""}
        </span>
      </div>
      {s.params.length > 0 && <div className="act-params">{s.params.join(" · ")}</div>}
      {s.summary && <div className="act-summary">{s.summary}</div>}
      {sources.length > 0 && (
        <table className="act-sources">
          <thead>
            <tr>
              <th scope="col">Fuente</th>
              <th scope="col">Resultados</th>
              <th scope="col">Mínimo</th>
              <th scope="col">Estado</th>
            </tr>
          </thead>
          <tbody>
            {sources.map(([id, v]) => (
              <tr key={id}>
                <th scope="row">{sourceLabel(id)}</th>
                <td>{v.count ? `${v.count}${v.note ? " días" : ""}` : "—"}</td>
                <td>{usd(v.minTotalUsd)}</td>
                <td>{v.status ?? "ok"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.ids && s.ids.length > 0 && <div className="act-ids">{s.ids.join(" · ")}</div>}
      {s.notes?.map((n) => (
        <div key={n} className="act-note">
          ⚠ {n}
        </div>
      ))}
      {s.error && <div className="act-error">{s.error}</div>}
      {s.late && (
        <div className="act-late">
          Se completó después ({stampLabel(s.late.at)}): {s.late.summary}
        </div>
      )}
    </li>
  );
}

/** Un pedido entero, para la pestaña Actividad IA. `focus`: abrirlo y llevarlo a la vista. */
export function ActivityRun({ run, defaultOpen, focus }: { run: TurnActivity; defaultOpen?: boolean; focus?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (focus && ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [focus]);
  const u = run.understood;
  return (
    <details className="act-run" data-status={run.status} open={defaultOpen || undefined} ref={ref}>
      <summary className="act-run-head">
        <span className="act-run-time">{stampLabel(run.at)}</span>
        <span className="act-run-request">«{run.request}»</span>
        <span className="act-run-status">{RUN_LABEL[run.status]}</span>
        {run.cost && <span className="act-run-cost">{usd(run.cost.totalUsd, 3)}</span>}
        {run.timing && <span className="act-run-cost">{secs(run.timing.totalMs)}</span>}
      </summary>

      <section className="act-block">
        <h4>Qué entendí</h4>
        <p>{u.trip.join(" · ")}</p>
        {u.assumptions.length > 0 && <p className="act-sub">Supuestos: {u.assumptions.join(" · ")}</p>}
        {u.requirements.length > 0 && <p className="act-sub">{u.requirements.join(" · ")}</p>}
      </section>

      <section className="act-block">
        <h4>Qué hice</h4>
        {run.steps.length ? (
          <ol className="act-steps">
            {run.steps.map((s) => (
              <Step key={s.id} s={s} />
            ))}
          </ol>
        ) : (
          <p className="act-sub">No usé herramientas.</p>
        )}
      </section>

      {run.recommendation && (run.recommendation.picks.length > 0 || run.recommendation.reasons.length > 0) && (
        <section className="act-block">
          <h4>Por qué lo recomendé</h4>
          <ul>
            {run.recommendation.picks.map((p) => (
              <li key={p.id}>
                <b>{p.label}</b>: <code>{p.id}</code> · {usd(p.totalUsd)} {p.source === "bookable" ? "reservable" : "referencia"} ({sourceLabel(p.provider)})
              </li>
            ))}
            {run.recommendation.reasons.map((r) => (
              <li key={r} className="act-sub">
                {r}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(run.answer || run.timing || run.cost) && (
        <footer className="act-foot">
          {run.answer && (
            <span>
              Respuesta: {run.answer.source === "ai" ? "IA" : "determinista (sin IA)"}
              {run.answer.guard && run.answer.guard !== "n/a" ? ` · guarda numérica ${run.answer.guard}` : ""}
            </span>
          )}
          {run.timing && (
            <span>
              Tiempo: {secs(run.timing.totalMs)} (IA {secs(run.timing.llmMs)}, proveedores {secs(run.timing.providersMs)})
            </span>
          )}
          {run.cost && (
            <span>
              Costo: IA {usd(run.cost.llmUsd, 3)} + proveedores {usd(run.cost.providerUsd, 3)} = {usd(run.cost.totalUsd, 3)} (tope {usd(run.cost.budgetUsd, 2)})
            </span>
          )}
          {run.model && <span>Modelo: {run.model}</span>}
        </footer>
      )}
    </details>
  );
}

/** La pestaña: los pedidos, el más reciente primero. */
export default function AgentActivity({ runs, focusId }: { runs: TurnActivity[]; focusId?: string | null }) {
  if (!runs.length) {
    return (
      <div className="ws-empty">
        <p className="ws-empty-title">Todavía no hay actividad del copiloto</p>
        <p className="ws-empty-text">Cuando le pidas algo, acá vas a ver qué entendió, qué buscó en cada fuente, cuánto tardó y cuánto costó.</p>
      </div>
    );
  }
  return (
    <div className="act-list">
      {/* El más reciente (o el que se pidió ver) abierto; los demás, plegados. */}
      {[...runs].reverse().map((r, i) => (
        <ActivityRun key={r.id} run={r} defaultOpen={i === 0 || r.id === focusId} focus={r.id === focusId} />
      ))}
    </div>
  );
}

/** Desplegable "qué hice" bajo una respuesta del chat. */
export function DidSummary({ run, onOpen }: { run: TurnActivity; onOpen?: () => void }) {
  return (
    <details className="cp-did">
      <summary>Qué hice</summary>
      <ul>
        {run.steps.map((s) => (
          <li key={s.id} data-status={s.status}>
            {stepLine(s)}
          </li>
        ))}
        {!run.steps.length && <li>Respondí sin buscar.</li>}
      </ul>
      {(run.cost || run.timing) && (
        <p className="cp-did-foot">
          {run.timing ? `${secs(run.timing.totalMs)}` : ""}
          {run.cost ? ` · ${usd(run.cost.totalUsd, 3)} (IA ${usd(run.cost.llmUsd, 3)} + proveedores ${usd(run.cost.providerUsd, 3)})` : ""}
        </p>
      )}
      {onOpen && (
        <button type="button" className="cp-mini" onClick={onOpen}>
          Ver en Actividad IA
        </button>
      )}
    </details>
  );
}
