"use client";

/**
 * SavedQuotes — panel de cotizaciones guardadas (Fase 0, single-user local).
 *
 * Guarda la sesión de cotización en curso como archivo JSON server-side (vía
 * `/api/quote`), lista las guardadas y permite recuperarlas o borrarlas. Recuperar
 * hidrata el `QuoteSession` entero (dispatch HYDRATE desde el padre).
 *
 * Sin dependencias visuales nuevas: reusa las clases del sistema (`card`, `card-head`,
 * `row`, botones `secondary`/`ghost`/`sm`, tokens de color claro/oscuro).
 */

import { useCallback, useEffect, useState } from "react";
import type { QuoteSessionV2 } from "@/lib/quote/v2/types";
import type { SavedQuote, SavedQuoteSummary } from "@/lib/quote/store";

interface Props {
  /** La sesión en curso (lo que se guarda). */
  session: QuoteSessionV2;
  /** Hidrata la sesión con una cotización recuperada (el padre la migra a v2). */
  onRecover: (session: unknown) => void;
  /** "card" = panel plegable (default); "panel" = contenido suelto, siempre abierto (popover). */
  variant?: "card" | "panel";
}

/** Formatea USD sin decimales (mismo criterio que el resto de la UI). */
function usd(n: number | null): string {
  if (n == null) return "—";
  return `US$ ${Math.round(n).toLocaleString("es-AR")}`;
}

/** Fecha corta legible desde un ISO. */
function shortDate(iso: string): string {
  return iso.slice(0, 10);
}

export default function SavedQuotes({ session, onRecover, variant = "card" }: Props) {
  const isPanel = variant === "panel";
  const [quotes, setQuotes] = useState<SavedQuoteSummary[]>([]);
  const [label, setLabel] = useState("");
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/quote", { cache: "no-store" });
      const data = (await res.json()) as { quotes?: SavedQuoteSummary[] };
      setQuotes(data.quotes ?? []);
    } catch {
      /* la lista es best-effort */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // ¿Hay algo que valga la pena guardar? (al menos un vuelo o una intención con ruta)
  const hasContent =
    session.options.some((o) => o.items.length > 0) ||
    Boolean(session.intent.route?.destinations?.length);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: currentId ?? undefined, label: label || undefined, session }),
      });
      const data = (await res.json()) as { quote?: SavedQuote; error?: { message?: string } };
      if (!res.ok || !data.quote) throw new Error(data.error?.message ?? "No se pudo guardar.");
      setCurrentId(data.quote.id);
      setLabel(data.quote.label);
      await refresh();
      setOpen(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo guardar la cotización.");
    } finally {
      setBusy(false);
    }
  }

  async function recover(id: string) {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/quote/${id}`, { cache: "no-store" });
      const data = (await res.json()) as { quote?: SavedQuote; error?: { message?: string } };
      if (!res.ok || !data.quote) throw new Error(data.error?.message ?? "No se encontró.");
      onRecover(data.quote.session);
      setCurrentId(data.quote.id);
      setLabel(data.quote.label);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo recuperar la cotización.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setErr(null);
    try {
      await fetch(`/api/quote/${id}`, { method: "DELETE" });
      if (currentId === id) {
        setCurrentId(null);
        setLabel("");
      }
      await refresh();
    } catch {
      /* borrar es best-effort */
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={isPanel ? "ws-saved" : "card flush"}>
      {!isPanel && (
      <div className="card-head">
        <div className="title">
          <h2>Cotizaciones guardadas</h2>
          <span className="count">{quotes.length}</span>
        </div>
        <button
          type="button"
          className="link sm"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          {open ? "Ocultar" : "Ver / guardar"}
        </button>
      </div>
      )}

      {(open || isPanel) && (
        <div style={{ padding: isPanel ? 0 : 16 }}>
          {/* Guardar la sesión en curso */}
          <div className="btn-row" style={{ marginTop: 0, marginBottom: 12 }}>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Nombre de la cotización (opcional)"
              style={{ flex: "1 1 220px", minWidth: 0 }}
              disabled={busy}
            />
            <button type="button" onClick={save} disabled={busy || !hasContent}>
              {currentId ? "Actualizar" : "Guardar cotización"}
            </button>
          </div>
          {currentId && (
            <p className="muted" style={{ margin: "0 0 12px", fontSize: 11.5 }}>
              Editando la cotización guardada <code>{currentId}</code>. “Guardar” la actualiza en el lugar.
            </p>
          )}
          {!hasContent && (
            <p className="muted" style={{ margin: "0 0 12px", fontSize: 11.5 }}>
              Todavía no hay nada para guardar: elegí un vuelo/hotel o describí el viaje.
            </p>
          )}
          {err && (
            <div className="error" style={{ marginBottom: 12 }}>
              {err}
            </div>
          )}

          {/* Lista de guardadas */}
          {quotes.length === 0 ? (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              No hay cotizaciones guardadas todavía.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {quotes.map((q) => (
                <div
                  key={q.id}
                  className="row"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "10px 14px",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="row-title" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {q.label}
                    </div>
                    <div className="row-meta">
                      {q.destination ?? "—"} · {usd(q.totalUsd)} · {shortDate(q.updatedAt)}
                    </div>
                  </div>
                  <div className="btn-row" style={{ marginTop: 0, flexWrap: "nowrap" }}>
                    <button type="button" className="secondary sm" onClick={() => recover(q.id)} disabled={busy}>
                      Recuperar
                    </button>
                    <button type="button" className="ghost sm" onClick={() => remove(q.id)} disabled={busy}>
                      Borrar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
