"use client";

import { useState } from "react";
import Orb, { type OrbPhase } from "@/components/motion/Orb";
import { IconStop } from "@/components/icons";
import { money, providerLabel } from "@/components/FlightResults";
import IntentEditor, { type IntentField } from "@/components/shell/IntentEditor";
import type { AskEntry, PlanEntry, TipEntry } from "@/lib/copilot/thread";
import type { WhyInfo } from "@/lib/copilot/presentation";
import { priceAgeHours, type DraftOption } from "@/lib/copilot/draft";
import { criterionLabel } from "@/lib/copilot/presentation";
import type { Assumption, Requirement } from "@/lib/copilot/state";
import { assumptionField } from "@/lib/copilot/assumptions";
import type { QuoteIntent } from "@/lib/quote/session";
import type { Pax } from "@/lib/quote/v2/types";
import { PriceLabel, ageLabel } from "./OptionCards";
import { perPerson } from "@/lib/copilot/pricing";

/** US$ con centavos (costos de búsquedas e IA). */
export function cents(n: number): string {
  return `US$ ${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
}

// ---------------------------------------------------------------- plan en vivo (T4.4)

const STEP_GLYPH: Record<PlanEntry["steps"][number]["status"], string> = { running: "", done: "✓", error: "✗" };
const PLAN_STATUS: Record<PlanEntry["status"], string> = {
  running: "En curso",
  done: "Listo",
  stopped: "Detenido",
  blocked: "Esperando tu OK",
  error: "No se pudo terminar",
};

export function PlanCard({ plan, phase, onStop }: { plan: PlanEntry; phase: OrbPhase; onStop: () => void }) {
  const running = plan.status === "running";
  const pct = plan.capUsd > 0 ? Math.min(100, (plan.spentUsd / plan.capUsd) * 100) : plan.spentUsd > 0 ? 100 : 0;
  return (
    <div className="cp-plan" data-status={plan.status} aria-busy={running || undefined}>
      <div className="cp-plan-head">
        {running ? <Orb phase={phase} size={20} /> : <span className="cp-plan-glyph" aria-hidden="true">✦</span>}
        <span className="cp-plan-title">{PLAN_STATUS[plan.status]}</span>
        <span className="ws-grow" />
        <span className="cp-plan-cost" title="Gasto del pedido (IA + búsquedas) contra el tope por pedido">
          {cents(plan.spentUsd)} {plan.capUsd > 0 ? `de ${cents(plan.capUsd)}` : "· tope: preguntar siempre"}
        </span>
        {running && (
          <button type="button" className="ws-stop cp-stop" onClick={onStop}>
            <IconStop size={12} />
            Detener
          </button>
        )}
      </div>
      {plan.capUsd > 0 && (
        <div className="cp-plan-bar" role="meter" aria-valuemin={0} aria-valuemax={plan.capUsd} aria-valuenow={plan.spentUsd} aria-label="Gasto contra el tope">
          <span style={{ width: `${pct}%` }} data-high={pct >= 80 || undefined} />
        </div>
      )}
      {plan.steps.length > 0 && (
        <ol className="cp-plan-steps">
          {plan.steps.map((s) => (
            <li key={s.id} data-status={s.status}>
              <span className="cp-plan-dot" aria-hidden="true">
                {STEP_GLYPH[s.status]}
              </span>
              <span className="cp-plan-label">
                {s.label}
                {s.error && <span className="cp-plan-err"> · {s.error}</span>}
              </span>
              <span className="cp-plan-step-cost">
                {s.status === "running" ? (s.estimateUsd > 0 ? `≈ ${cents(s.estimateUsd)}` : "gratis") : s.costUsd > 0 ? cents(s.costUsd) : "gratis"}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- pregunta con opciones (T4.2)

export function AskCard({ ask, busy, onAnswer }: { ask: AskEntry; busy: boolean; onAnswer: (choice: string) => void }) {
  return (
    <div className="cp-ask" data-status={ask.status}>
      <p className="cp-ask-q">{ask.question}</p>
      <div className="gi-chips" role="group" aria-label="Opciones">
        {ask.options.map((o) => (
          <button
            key={o}
            type="button"
            className="gi-chip"
            aria-pressed={ask.answer === o}
            disabled={ask.status !== "pending" || busy}
            onClick={() => onAnswer(o)}
          >
            {o}
          </button>
        ))}
      </div>
      {ask.status === "expired" && <span className="cp-hint">La pregunta venció: escribí de nuevo el pedido.</span>}
    </div>
  );
}

// ---------------------------------------------------------------- iniciativas (T4.7)

export function TipCard({ tip, children, onAction, onDone }: { tip: TipEntry; children?: React.ReactNode; onAction?: () => void; onDone: () => void }) {
  return (
    <div className="cp-tip" data-kind={tip.kind} data-done={tip.done || undefined}>
      <p className="cp-tip-text">
        <span className="cp-tip-glyph" aria-hidden="true">
          {tip.kind === "savings" ? "↘" : "✦"}
        </span>
        {tip.text}
      </p>
      {children}
      {!tip.done && (
        <div className="cp-tip-actions">
          {onAction && (
            <button type="button" className="ws-btn-primary cp-mini-primary" onClick={onAction}>
              {tip.kind === "alternatives" ? "Armar el borrador" : "Usar esta"}
            </button>
          )}
          <button type="button" className="cp-mini" onClick={onDone}>
            {tip.kind === "alternatives" ? "Ahora no" : "Descartar"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- ver por qué (T4.5)

export function WhyDetails({ why }: { why: WhyInfo }) {
  return (
    <details className="cp-why">
      <summary>Ver por qué</summary>
      {why.criteria.length > 0 && (
        <div className="cp-why-block">
          <span className="cp-why-title">Criterios del pedido</span>
          <ul>
            {why.criteria.map((c) => (
              <li key={c.label} data-ok={c.failed.length === 0 || undefined}>
                {c.failed.length === 0 ? "✓" : "✗"} {c.label}
                <span className="cp-why-sub">
                  {" "}
                  ({c.strength === "constraint" ? "restricción" : "preferencia"}
                  {c.met.length + c.failed.length > 0 ? ` · cumplen ${c.met.length} de ${c.met.length + c.failed.length}` : ""}
                  {c.failed.length ? ` · no: ${c.failed.join(", ")}` : ""})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {why.prices.length > 0 && (
        <div className="cp-why-block">
          <span className="cp-why-title">Fuente de cada precio</span>
          <ul>
            {why.prices.map((p) => (
              <li key={p.id}>
                <span className="cp-card-id">{p.id}</span> · <PriceLabel totalUsd={p.priceUsd} perPersonUsd={p.perPersonUsd} pax={p.pax} /> ·{" "}
                {p.source === "bookable" ? "reservable" : "referencia, no se vende"} ({providerLabel(p.provider)}){p.at ? ` · ${ageLabel(p.at)}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      {why.assumptions.length > 0 && (
        <div className="cp-why-block">
          <span className="cp-why-title">Supuestos</span>
          <ul>
            {why.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

// ---------------------------------------------------------------- borrador de cotización (T4.6)

/** `pax`: pasajeros que pagan; la venta se muestra en total y, con más de uno, por persona. */
export function DraftTable({ options, ttlHours, now, pax = 1 }: { options: DraftOption[]; ttlHours: number; now: string; pax?: number }) {
  return (
    <div className="cp-draft">
      <div className="cp-compare-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Opción</th>
              <th scope="col">Neto</th>
              <th scope="col">Markup</th>
              <th scope="col">Venta</th>
              <th scope="col">Ganancia</th>
            </tr>
          </thead>
          <tbody>
            {options.map((o) => {
              const age = priceAgeHours(o.pricedAt, now);
              const stale = age === null || age > ttlHours;
              return (
                <tr key={o.tier}>
                  <th scope="row">
                    <span className="cp-draft-label">{o.label}</span>
                    <span className="cp-draft-sum">{o.summary}</span>
                    <span className="cp-card-id" data-stale={stale || undefined}>
                      {o.itineraryId} · {providerLabel(o.provider)}
                      {o.pricedAt ? ` · ${ageLabel(o.pricedAt)}` : ""}
                      {stale ? " · se re-verifica" : ""}
                    </span>
                  </th>
                  <td>{money(o.netUsd, "USD")}</td>
                  <td>{o.markupPercent}%</td>
                  <td>
                    <PriceLabel totalUsd={o.sellUsd} perPersonUsd={perPerson(o.sellUsd, pax)} pax={pax} />
                  </td>
                  <td>{money(o.marginUsd, "USD")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="cp-hint">Solo el vuelo, calculado como en la cotización. Al aplicar se crean las opciones; nunca se reserva ni se manda nada.</p>
    </div>
  );
}

// ---------------------------------------------------------------- ficha editable (T4.1)

export interface BriefToken {
  field: IntentField;
  label: string;
}

/**
 * La ficha del pedido como chips: tocar uno lo edita en el lugar (sin reescribir el
 * pedido); lo que el copiloto ASUMIÓ queda marcado como supuesto hasta que lo confirmes.
 */
export function SearchBrief({
  tokens,
  intent,
  pax,
  assumptions,
  requirements,
  busy,
  onApply,
  onConfirmAssumption,
  onRemoveAssumption,
  onRemoveRequirement,
}: {
  tokens: BriefToken[];
  intent: QuoteIntent;
  pax: Pax;
  assumptions: Assumption[];
  requirements: Requirement[];
  busy: boolean;
  onApply: (patch: Partial<QuoteIntent>, search: boolean) => string[];
  onConfirmAssumption: (id: string) => void;
  onRemoveAssumption: (id: string) => void;
  onRemoveRequirement: (id: string) => void;
}) {
  const [editing, setEditing] = useState<IntentField | null>(null);
  const open = assumptions.filter((a) => !a.confirmed);
  // Cada supuesto marca el chip de su campo (el que trae o el que dice su texto); uno
  // sin chip queda suelto. Varios sobre el mismo chip ("Origen COR", "Destino MAD") van juntos.
  const byField = new Map<string, Assumption[]>();
  for (const a of open) {
    const f = assumptionField(a);
    if (f && tokens.some((t) => t.field === f)) byField.set(f, [...(byField.get(f) ?? []), a]);
  }
  const loose = open.filter((a) => ![...byField.values()].some((g) => g.includes(a)));
  const confirmField = (field: string) => byField.get(field)?.forEach((a) => onConfirmAssumption(a.id));
  return (
    <div className="cp-ficha" aria-label="Ficha de la búsqueda">
      <div className="cp-ficha-chips">
        {tokens.map((t) => {
          const assumed = byField.get(t.field);
          const said = assumed?.map((a) => a.text).join(" · ");
          return (
            <span key={t.field} className="cp-ficha-chip" data-assumed={assumed ? true : undefined}>
              <button
                type="button"
                className="cp-ficha-btn"
                aria-expanded={editing === t.field}
                title={assumed ? `Supuesto: ${said}. Tocá para cambiarlo.` : "Tocá para cambiarlo"}
                onClick={() => setEditing((e) => (e === t.field ? null : t.field))}
              >
                {/* Un campo vacío ("¿noches?") que el copiloto asumió muestra lo asumido ("Solo ida"). */}
                {assumed && t.label.startsWith("¿") ? assumed[0].text : t.label}
                {assumed && <span className="cp-ficha-tag">supuesto</span>}
              </button>
              {assumed && (
                <button type="button" className="ws-chip-x" aria-label={`Confirmar ${said}`} title="Confirmar" onClick={() => confirmField(t.field)}>
                  ✓
                </button>
              )}
            </span>
          );
        })}
        {requirements.map((r) => (
          <span key={r.id} className="cp-ficha-chip" data-kind={r.strength}>
            <span className="cp-ficha-static" title={r.strength === "constraint" ? "Restricción: filtra" : "Preferencia: ordena"}>
              {r.strength === "preference" ? "prefiere " : ""}
              {criterionLabel(r.criterion)}
            </span>
            <button type="button" className="ws-chip-x" aria-label={`Quitar ${criterionLabel(r.criterion)}`} title="Quitar" onClick={() => onRemoveRequirement(r.id)}>
              ×
            </button>
          </span>
        ))}
        {loose.map((a) => (
          <span key={a.id} className="cp-ficha-chip" data-assumed>
            <span className="cp-ficha-static">
              {a.text}
              <span className="cp-ficha-tag">supuesto</span>
            </span>
            <button type="button" className="ws-chip-x" aria-label={`Confirmar ${a.text}`} title="Confirmar" onClick={() => onConfirmAssumption(a.id)}>
              ✓
            </button>
            <button type="button" className="ws-chip-x" aria-label={`Quitar ${a.text}`} title="Quitar" onClick={() => onRemoveAssumption(a.id)}>
              ×
            </button>
          </span>
        ))}
      </div>
      {editing && (
        <div className="cp-ficha-editor">
          <IntentEditor
            key={editing}
            field={editing}
            intent={intent}
            pax={pax}
            busy={busy}
            onApply={(patch, search) => {
              const miss = onApply(patch, search);
              if (!miss.length) confirmField(editing);
              return miss;
            }}
            onClose={() => setEditing(null)}
          />
        </div>
      )}
    </div>
  );
}
