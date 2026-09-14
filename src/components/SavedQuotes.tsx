"use client";

/**
 * SavedQuotes — cotizaciones recientes (popover de la barra superior).
 *
 * Desde F5 no hay "Guardar": la cotización en curso se autoguarda (`useAutosave`).
 * Esto solo lista las guardadas para abrir o borrar una. Abrir hidrata la sesión
 * entera y hace que el autoguardado siga sobre ese mismo id.
 */

import { useCallback, useEffect, useState } from "react";
import type { SavedQuote, SavedQuoteSummary } from "@/lib/quote/store";
import { usd } from "@/lib/ui/money";

interface Props {
  /** Id de la cotización abierta (se marca en la lista). */
  currentId: string | null;
  onRecover: (session: unknown, meta: { id: string; label: string }) => void;
  onDeleted?: (id: string) => void;
  /** Cuántas mostrar (la lista completa vive en /cotizaciones). */
  limit?: number;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString("es-AR", { day: "numeric", month: "short" });
}

export default function SavedQuotes({ currentId, onRecover, onDeleted, limit = 8 }: Props) {
  const [quotes, setQuotes] = useState<SavedQuoteSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/quote", { cache: "no-store" });
      const data = (await res.json()) as { quotes?: SavedQuoteSummary[] };
      setQuotes(data.quotes ?? []);
    } catch {
      setQuotes([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function recover(id: string) {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/quote/${id}`, { cache: "no-store" });
      const data = (await res.json()) as { quote?: SavedQuote; error?: { message?: string } };
      if (!res.ok || !data.quote) throw new Error(data.error?.message ?? "No se encontró.");
      onRecover(data.quote.session, { id: data.quote.id, label: data.quote.label });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo abrir la cotización.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/quote/${id}`, { method: "DELETE" });
      onDeleted?.(id);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  if (quotes === null) return <p className="ws-saved-empty">Cargando…</p>;

  return (
    <div className="ws-saved">
      {err && <div className="error">{err}</div>}
      {quotes.length === 0 ? (
        <p className="ws-saved-empty">Todavía no hay cotizaciones guardadas. Se guardan solas cuando agregás algo.</p>
      ) : (
        <ul className="ws-saved-list">
          {quotes.slice(0, limit).map((q) => (
            <li key={q.id} className="ws-saved-row" data-current={q.id === currentId || undefined}>
              <button type="button" className="ws-saved-open" onClick={() => recover(q.id)} disabled={busy}>
                <span className="ws-saved-label">{q.label}</span>
                <span className="ws-saved-meta">
                  {[q.destination, q.totalUsd != null ? usd(q.totalUsd) : null, shortDate(q.updatedAt)].filter(Boolean).join(" · ")}
                  {q.id === currentId ? " · abierta" : ""}
                </span>
              </button>
              <button
                type="button"
                className="ws-item-x ws-saved-x"
                onClick={() => remove(q.id)}
                disabled={busy}
                aria-label={`Borrar ${q.label}`}
                title="Borrar"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
