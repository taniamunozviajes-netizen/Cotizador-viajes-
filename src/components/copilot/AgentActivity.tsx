"use client";

import { useEffect, useRef, useState } from "react";
import { sourceLabel, stampLabel, stepLine, type ActivityStep, type StepAudit, type TurnActivity } from "@/lib/copilot/activity";
import { auditDataset, evidenceText, guardLine, legacyStepAudit } from "@/lib/copilot/audit";
import type { QuoteSearchState } from "@/lib/copilot/state";

/**
 * Lo que hizo el copiloto en cada pedido (pestaña "Actividad IA" y desplegable "qué
 * hice" del chat): qué entendió, cada herramienta con sus parámetros legibles y lo que
 * trajo cada fuente, errores y tiempos, las consultas sobre el dataset, por qué
 * recomendó y cuánto costó (IA + proveedores). Todo sale del registro determinista del
 * orquestador: nada lo redacta la IA.
 *
 * La vista "Auditoría" lee las filas del dataset guardado en la cotización (todas, no
 * solo las que recibió la IA): vuelos, horarios, escalas, precio total y por persona,
 * fuente, por qué quedó afuera cada una y de qué fila sale cada monto de la respuesta.
 */

const usd = (n: number | null | undefined, digits = 0) =>
  typeof n === "number" ? `US$ ${n.toLocaleString("es-AR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : "—";
const secs = (ms: number | null | undefined) => (typeof ms === "number" ? `${(ms / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} s` : "—");
const dm = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "");
const hm = (min: number | null) => (min === null ? "—" : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`);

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

/** Filas visibles antes de "Ver las N". */
const ROWS_PREVIEW = 10;

interface AuditCtx {
  state: QuoteSearchState;
  pax: number;
  /** Ids recomendados en el pedido. */
  picks: Set<string>;
}

/** Las filas que tocó un paso, leídas del dataset guardado. */
function AuditTable({ audit, ctx, legacy }: { audit: StepAudit; ctx: AuditCtx; legacy: boolean }) {
  const [all, setAll] = useState(false);
  const d = auditDataset(audit, ctx.state, ctx.pax);
  if (!d.rows.length) {
    return (
      <p className="act-sub">
        {d.available ? "El dataset no tiene filas." : "El dataset de este paso ya no está guardado (la cotización conserva las últimas búsquedas)."}
      </p>
    );
  }
  const filtered = audit.filter !== undefined;
  const shown = all ? d.rows : d.rows.slice(0, ROWS_PREVIEW);
  const stats = (["bookable", "reference"] as const).flatMap((src) => {
    const p = d.prices[src];
    return p ? [`${src === "bookable" ? "Reservable" : "Referencia"}: mín ${usd(p.min)} · mediana ${usd(p.median)} · máx ${usd(p.max)}`] : [];
  });
  return (
    <div className="act-audit">
      <p className="act-sub">
        {d.rows.length} itinerarios ({d.bySource.map((b) => `${sourceLabel(b.provider)} ${b.count}`).join(", ")}).{" "}
        {legacy
          ? "Pedido anterior al registro completo: no quedó qué filas recibió la IA ni el filtro que usó."
          : `La IA recibió ${audit.seenIds.length} fila por fila${d.rows.length > audit.seenIds.length ? ` y las estadísticas de los ${d.rows.length}` : ""}${
              audit.matched !== undefined ? `; cumplen el filtro ${audit.matched} de ${audit.total ?? d.rows.length}` : ""
            }.`}
      </p>
      {stats.length > 0 && <p className="act-sub">{stats.join(" — ")}</p>}
      <div className="act-rows-wrap">
        <table className="act-rows">
          <thead>
            <tr>
              <th scope="col">Itinerario</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col" className="num">
                Por persona
              </th>
              <th scope="col">Fuente</th>
              {filtered && <th scope="col">Filtro</th>}
              <th scope="col">Vuelos</th>
              <th scope="col">Salida</th>
              <th scope="col">Escalas</th>
              <th scope="col">Duración</th>
              <th scope="col">Valija</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ row: r, outbound, inbound, perPersonUsd, pax, seen, fails }) => (
              <tr key={r.id} data-out={fails.length ? true : undefined}>
                <td>
                  <code>{r.id}</code>
                  {ctx.picks.has(r.id) && <span className="act-tag">recomendada</span>}
                  {seen && <span className="act-tag">la vio la IA</span>}
                </td>
                <td className="num">{usd(r.priceUsd)}</td>
                <td className="num">
                  {usd(perPersonUsd)}
                  <span className="act-line">{pax} pax</span>
                </td>
                <td>
                  {r.source === "bookable" ? "reservable" : "referencia"}
                  <span className="act-line">{sourceLabel(r.provider)}</span>
                </td>
                {filtered && <td>{fails.length ? `no: ${fails.join(", ")}` : "cumple"}</td>}
                <td>
                  {outbound ?? r.carriers.join("/")}
                  {inbound && <span className="act-line">vuelta {inbound}</span>}
                </td>
                <td>
                  {dm(r.departureDate)} {r.departureTime}
                  {r.returnDate && <span className="act-line">vuelve {dm(r.returnDate)}</span>}
                </td>
                <td>
                  {r.stops === 0 ? "directo" : `${r.stops} por tramo`}
                  {r.layovers.length > 0 && (
                    <span className="act-line">
                      {[...new Set(r.layovers.map((l) => l.airport))].join(", ")} · máx {hm(r.longestLayoverMinutes)}
                    </span>
                  )}
                </td>
                <td>{hm(r.durationMinutes)}</td>
                <td>{r.checkedBags === null ? "—" : r.checkedBags}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.rows.length > ROWS_PREVIEW && (
        <button type="button" className="ws-link-btn" onClick={() => setAll((v) => !v)}>
          {all ? `Ver solo las primeras ${ROWS_PREVIEW}` : `Ver las ${d.rows.length}`}
        </button>
      )}
    </div>
  );
}

function Step({ s, audit }: { s: ActivityStep; audit?: AuditCtx }) {
  const sources = Object.entries(s.bySource ?? {});
  const stepAudit = audit ? (s.audit ?? legacyStepAudit(s, audit.state)) : undefined;
  const touched = !!stepAudit && (stepAudit.searchIds.length > 0 || stepAudit.seenIds.length > 0);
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
      {audit && stepAudit && touched ? (
        <AuditTable audit={stepAudit} ctx={audit} legacy={!s.audit} />
      ) : (
        s.ids && s.ids.length > 0 && <div className="act-ids">{s.ids.join(" · ")}</div>
      )}
      {audit && s.audit && Object.keys(s.audit.args).length > 0 && (
        <details className="act-args">
          <summary>Parámetros que mandó la IA</summary>
          <pre>{JSON.stringify(s.audit.args, null, 2)}</pre>
        </details>
      )}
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

function CopyEvidence({ run, state, pax }: { run: TurnActivity; state: QuoteSearchState; pax: number }) {
  const [done, setDone] = useState<"ok" | "error" | null>(null);
  const copy = async () => {
    const text = evidenceText(run, state, pax);
    try {
      await navigator.clipboard.writeText(text);
      setDone("ok");
    } catch {
      // Sin permiso de portapapeles (un navegador embebido, por ejemplo): la copia clásica.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      setDone(ok ? "ok" : "error");
    }
    setTimeout(() => setDone(null), 2000);
  };
  return (
    <button type="button" className="ws-btn" onClick={copy}>
      {done === "ok" ? "Copiado" : done === "error" ? "No se pudo copiar" : "Copiar respaldo"}
    </button>
  );
}

/** Un pedido entero, para la pestaña Actividad IA. `focus`: abrirlo y llevarlo a la vista. */
export function ActivityRun({
  run,
  defaultOpen,
  focus,
  state,
  pax,
}: {
  run: TurnActivity;
  defaultOpen?: boolean;
  focus?: boolean;
  state: QuoteSearchState;
  pax: number;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [auditing, setAuditing] = useState(false);
  useEffect(() => {
    if (focus && ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [focus]);
  const u = run.understood;
  const picks = new Set(run.recommendation?.picks.map((p) => p.id) ?? []);
  return (
    <details className="act-run" data-status={run.status} open={defaultOpen || undefined} ref={ref}>
      <summary className="act-run-head">
        <span className="act-run-time">{stampLabel(run.at)}</span>
        <span className="act-run-request">«{run.request}»</span>
        <span className="act-run-status">{RUN_LABEL[run.status]}</span>
        {run.cost && <span className="act-run-cost">{usd(run.cost.totalUsd, 3)}</span>}
        {run.timing && <span className="act-run-cost">{secs(run.timing.totalMs)}</span>}
      </summary>

      <div className="act-toolbar">
        <div className="segmented sm" role="group" aria-label="Vista del pedido">
          <button type="button" className={auditing ? undefined : "on"} aria-pressed={!auditing} onClick={() => setAuditing(false)}>
            Resumen
          </button>
          <button type="button" className={auditing ? "on" : undefined} aria-pressed={auditing} onClick={() => setAuditing(true)}>
            Auditoría
          </button>
        </div>
        <CopyEvidence run={run} state={state} pax={pax} />
      </div>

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
              <Step key={s.id} s={s} audit={auditing ? { state, pax, picks } : undefined} />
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

      {auditing && run.answer && (
        <section className="act-block">
          <h4>Guarda numérica</h4>
          <p>{guardLine(run.guardAudit, run.answer.guard)}</p>
          {run.guardAudit && run.guardAudit.mentions.length > 0 && (
            <ul>
              {run.guardAudit.mentions.map((m) => (
                <li key={m.raw}>
                  {m.raw} →{" "}
                  {m.ids.length ? (
                    <code>{m.ids.join(", ")}</code>
                  ) : (
                    <span className="act-sub">sin fila con ese precio exacto (estadística, diferencia o algo mostrado antes)</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!run.guardAudit && <p className="act-sub">Este pedido es anterior al registro de montos por fila.</p>}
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
export default function AgentActivity({
  runs,
  focusId,
  state,
  pax,
}: {
  runs: TurnActivity[];
  focusId?: string | null;
  /** El estado del copiloto: de ahí salen las filas que audita cada pedido. */
  state: QuoteSearchState;
  /** Pasajeros que pagan del pedido (si una búsqueda no los guardó). */
  pax: number;
}) {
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
        <ActivityRun key={r.id} run={r} defaultOpen={i === 0 || r.id === focusId} focus={r.id === focusId} state={state} pax={pax} />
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
