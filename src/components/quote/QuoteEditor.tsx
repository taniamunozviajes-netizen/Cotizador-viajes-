"use client";

import { useEffect, useState } from "react";
import { IconMinus, IconPlus } from "@/components/icons";
import { suggestedSlots, type SuggestedSlot } from "@/lib/quote/v2/builder";
import { canReprice } from "@/lib/quote/v2/reprice";
import { effectiveMarkup, optionTotals, perPaxUsd, sellUsd } from "@/lib/quote/v2/selectors";
import type { ItemKind, Pax, QuoteActionV2, QuoteItem, QuoteOption, QuoteSessionV2 } from "@/lib/quote/v2/types";
import { amount, usd } from "@/lib/ui/money";
import { payingPax } from "@/lib/quote/v2/items";
import { KIND_LABEL } from "./QuoteItems";

type ManualKind = Extract<ItemKind, "transfer" | "insurance" | "extra">;

export interface ManualDraft {
  kind: ManualKind;
  title: string;
  meta: string;
}

interface Props {
  session: QuoteSessionV2;
  option: QuoteOption;
  dispatch: (a: QuoteActionV2) => void;
  onRemove: (itemId: string) => void;
  onAddManual: (kind: ManualKind, title: string, netUsd: number, meta: string) => void;
  onReprice: (items: QuoteItem[]) => void;
  repricing: string[];
  /** Borrador que llega de una sugerencia elegida en la vista normal. */
  draft: ManualDraft | null;
  onDraftUsed: () => void;
}

const PAX_FIELDS: { key: keyof Pax; label: string; hint: string }[] = [
  { key: "adults", label: "Adultos", hint: "12+ años" },
  { key: "children", label: "Niños", hint: "2–11" },
  { key: "infantsInSeat", label: "Infantes con asiento", hint: "< 2" },
  { key: "infantsOnLap", label: "Infantes en brazos", hint: "< 2, no pagan asiento" },
];

/** Celda de margen: vacía = usa el de la opción; con valor = margen propio (punto). */
function MarkupCell({ item, option, dispatch }: { item: QuoteItem; option: QuoteOption; dispatch: Props["dispatch"] }) {
  const own = typeof item.markupPercent === "number";
  return (
    <span className="qb-mk">
      {own && <span className="qb-mk-dot" title="Margen propio del ítem" aria-hidden="true" />}
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={100}
        aria-label={`Margen de ${item.title} (%)`}
        placeholder={String(option.markupPercent)}
        value={own ? item.markupPercent : ""}
        onChange={(e) =>
          dispatch({
            type: "SET_ITEM_MARKUP",
            itemId: item.id,
            optionId: option.id,
            percent: e.target.value === "" ? undefined : Math.max(0, Math.min(100, Number(e.target.value))),
          })
        }
      />
      <span aria-hidden="true">%</span>
      {own && (
        <button
          type="button"
          className="qb-mk-reset"
          title={`Usar el de la opción (${option.markupPercent}%)`}
          aria-label="Usar el margen de la opción"
          onClick={() => dispatch({ type: "SET_ITEM_MARKUP", itemId: item.id, optionId: option.id, percent: undefined })}
        >
          ×
        </button>
      )}
    </span>
  );
}

/**
 * Editor de la cotización (estado `editor`, 560px): tabla de ítems con neto, margen
 * por ítem, venta y por persona; carga manual de traslados/asistencia/extras; pax por
 * tipo; comparación de opciones; texto para el cliente y validez.
 */
export default function QuoteEditor(props: Props) {
  const { session, option, dispatch, repricing } = props;
  const [kind, setKind] = useState<ManualKind>("transfer");
  const [title, setTitle] = useState("");
  const [meta, setMeta] = useState("");
  const [net, setNet] = useState("");

  const { draft, onDraftUsed } = props;
  useEffect(() => {
    if (!draft) return;
    setKind(draft.kind);
    setTitle(draft.title);
    setMeta(draft.meta);
    setNet("");
    onDraftUsed();
    window.setTimeout(() => document.getElementById("qb-add-net")?.focus(), 30);
  }, [draft, onDraftUsed]);

  const slots = suggestedSlots(option);
  const applySlot = (s: SuggestedSlot) => {
    setKind(s.kind);
    setTitle(s.title);
    setMeta(s.meta);
    window.setTimeout(() => document.getElementById("qb-add-net")?.focus(), 30);
  };

  const netValue = Number(net.replace(",", "."));
  const canAdd = title.trim().length > 0 && net !== "" && Number.isFinite(netValue) && netValue >= 0;
  function add() {
    if (!canAdd) return;
    props.onAddManual(kind, title, netValue, meta);
    setTitle("");
    setMeta("");
    setNet("");
  }

  const repriceable = option.items.filter(canReprice);
  const setPax = (key: keyof Pax, value: number) =>
    dispatch({ type: "SET_PAX", pax: { ...session.pax, [key]: Math.max(key === "adults" ? 1 : 0, Math.min(9, value)) } });

  return (
    <div className="qb-editor">
      {option.items.length > 0 && (
        <section className="qb-section">
          <div className="qb-section-head">
            <h3>Ítems de la opción {option.label}</h3>
            {repriceable.length > 0 && (
              <button
                type="button"
                className="ws-btn quiet"
                disabled={repricing.length > 0}
                onClick={() => props.onReprice(repriceable)}
              >
                {repricing.length ? "Re-cotizando…" : "Re-cotizar todo"}
              </button>
            )}
          </div>
          <div className="qb-table-wrap">
            <table className="qb-table">
              <thead>
                <tr>
                  <th>Ítem</th>
                  <th className="num" data-seller>Neto</th>
                  <th className="num" data-seller>Margen</th>
                  <th className="num">Venta</th>
                  <th className="num">Por pax</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {option.items.map((item) => {
                  const manual = item.source === "manual";
                  const busy = repricing.includes(item.id);
                  return (
                    <tr key={item.id} data-busy={busy || undefined}>
                      <td>
                        <span className="qb-item-kind">
                          {KIND_LABEL[item.kind]}
                          {item.status !== "confirmed" && <span className={`qb-status is-${item.status}`}>{item.status === "stale" ? "no disponible" : item.status === "reference" ? "referencia" : "estimado"}</span>}
                        </span>
                        {manual ? (
                          <input
                            className="qb-cell-input qb-title-input"
                            value={item.title}
                            aria-label="Descripción"
                            onChange={(e) => dispatch({ type: "UPDATE_ITEM", itemId: item.id, optionId: option.id, patch: { title: e.target.value } })}
                          />
                        ) : (
                          <span className="qb-item-title">{item.title}</span>
                        )}
                        {item.meta && <span className="qb-item-meta">{item.meta}</span>}
                      </td>
                      <td className="num" data-seller>
                        {manual ? (
                          <input
                            className="qb-cell-input qb-num-input"
                            type="number"
                            min={0}
                            value={item.netUsd}
                            aria-label={`Neto de ${item.title} (USD)`}
                            onChange={(e) =>
                              e.target.value !== "" &&
                              dispatch({ type: "UPDATE_ITEM", itemId: item.id, optionId: option.id, patch: { netUsd: Number(e.target.value) } })
                            }
                          />
                        ) : (
                          amount(item.netUsd)
                        )}
                      </td>
                      <td className="num" data-seller>
                        <MarkupCell item={item} option={option} dispatch={dispatch} />
                      </td>
                      <td className="num strong" title={`${effectiveMarkup(item, option)}% sobre el neto`}>
                        {amount(sellUsd(item, option))}
                      </td>
                      <td className="num muted">{item.pricedPax > 1 ? amount(perPaxUsd(item, option)) : "—"}</td>
                      <td className="actions">
                        {canReprice(item) && (
                          <button
                            type="button"
                            className="qb-icon-btn"
                            disabled={busy}
                            title="Re-cotizar este ítem"
                            aria-label={`Re-cotizar ${item.title}`}
                            onClick={() => props.onReprice([item])}
                          >
                            <span className={busy ? "qb-spin" : undefined} aria-hidden="true">↻</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="qb-icon-btn"
                          title="Quitar"
                          aria-label={`Quitar ${item.title}`}
                          onClick={() => props.onRemove(item.id)}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="qb-section">
        <div className="qb-section-head">
          <h3>Agregar traslado, asistencia o extra</h3>
        </div>
        {slots.length > 0 && (
          <div className="qb-slots">
            {slots.map((s) => (
              <button key={s.kind} type="button" className="qb-slot" onClick={() => applySlot(s)}>
                <IconPlus size={12} />
                {s.title}
                {s.meta && <span className="qb-slot-meta">{s.meta}</span>}
              </button>
            ))}
          </div>
        )}
        <form
          className="qb-add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <select value={kind} onChange={(e) => setKind(e.target.value as ManualKind)} aria-label="Tipo">
            <option value="transfer">Traslado</option>
            <option value="insurance">Asistencia</option>
            <option value="extra">Extra</option>
          </select>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Descripción" aria-label="Descripción" />
          <input
            id="qb-add-net"
            value={net}
            onChange={(e) => setNet(e.target.value)}
            placeholder="Neto US$"
            inputMode="decimal"
            aria-label="Neto en USD"
            className="qb-add-net"
          />
          <button type="submit" className="ws-btn" disabled={!canAdd} title={canAdd ? undefined : "Completá la descripción y el neto"}>
            Agregar
          </button>
        </form>
      </section>

      <section className="qb-section">
        <div className="qb-section-head">
          <h3>Pasajeros</h3>
        </div>
        <div className="qb-pax">
          {PAX_FIELDS.map((f) => (
            <div key={f.key} className="qb-pax-row">
              <span>
                {f.label}
                <span className="qb-pax-hint">{f.hint}</span>
              </span>
              <span className="qb-stepper">
                <button type="button" aria-label={`Menos ${f.label.toLowerCase()}`} onClick={() => setPax(f.key, session.pax[f.key] - 1)}>
                  <IconMinus size={12} />
                </button>
                <output>{session.pax[f.key]}</output>
                <button type="button" aria-label={`Más ${f.label.toLowerCase()}`} onClick={() => setPax(f.key, session.pax[f.key] + 1)}>
                  <IconPlus size={12} />
                </button>
              </span>
            </div>
          ))}
        </div>
        {option.items.some((i) => i.kind === "flight" && i.pricedPax !== payingPax(session.pax)) && (
          <p className="qb-note">Los pasajeros no coinciden con los del vuelo cotizado: buscá el vuelo de nuevo para actualizar el precio.</p>
        )}
      </section>

      {session.options.length > 1 && (
        <section className="qb-section">
          <div className="qb-section-head">
            <h3>Comparar opciones</h3>
          </div>
          <div className="qb-table-wrap">
            <table className="qb-table qb-compare">
              <thead>
                <tr>
                  <th>Opción</th>
                  <th>Contenido</th>
                  <th className="num">Total</th>
                  <th className="num">Por persona</th>
                </tr>
              </thead>
              <tbody>
                {session.options.map((o) => {
                  const t = optionTotals(o);
                  const hotel = o.items.find((i) => i.kind === "hotel");
                  return (
                    <tr
                      key={o.id}
                      className={o.id === session.activeOptionId ? "is-active" : undefined}
                      onClick={() => dispatch({ type: "SET_ACTIVE_OPTION", optionId: o.id })}
                    >
                      <td className="strong">{o.label}</td>
                      <td className="muted">
                        {hotel ? hotel.title.split(" · ")[0] : "sin hotel"} · {t.itemCount} ítems
                      </td>
                      <td className="num strong">{t.itemCount ? usd(t.totalUsd) : "—"}</td>
                      <td className="num">{t.itemCount ? usd(t.perPaxUsd) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="qb-section">
        <div className="qb-section-head">
          <h3>Para el cliente</h3>
        </div>
        <div className="qb-text-grid">
          <label>
            <span>Incluye</span>
            <textarea
              rows={3}
              value={option.includes ?? ""}
              placeholder="Uno por línea. Vacío: se listan los ítems."
              onChange={(e) => dispatch({ type: "SET_OPTION_TEXT", includes: e.target.value, optionId: option.id })}
            />
          </label>
          <label>
            <span>No incluye</span>
            <textarea
              rows={3}
              value={option.excludes ?? ""}
              placeholder="Uno por línea"
              onChange={(e) => dispatch({ type: "SET_OPTION_TEXT", excludes: e.target.value, optionId: option.id })}
            />
          </label>
          <label className="qb-valid">
            <span>Precios válidos hasta</span>
            <input
              type="date"
              value={session.validUntil ?? ""}
              onChange={(e) => dispatch({ type: "SET_VALID_UNTIL", date: e.target.value })}
            />
          </label>
        </div>
      </section>
    </div>
  );
}
