"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { SavedQuoteSummary } from "@/lib/quote/store";

function usd(n: number | null): string {
  return n == null ? "—" : `US$ ${Math.round(n).toLocaleString("es-AR")}`;
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso.slice(0, 10)
    : d.toLocaleDateString("es-AR", { day: "numeric", month: "short", year: "numeric" });
}

/** Lista de cotizaciones guardadas. Abrir una la carga en el workspace. */
export default function CotizacionesPage() {
  const [quotes, setQuotes] = useState<SavedQuoteSummary[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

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

  async function remove(q: SavedQuoteSummary) {
    if (!window.confirm(`¿Borrar "${q.label}"? No se puede deshacer.`)) return;
    setBusyId(q.id);
    try {
      await fetch(`/api/quote/${q.id}`, { method: "DELETE" });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="ws-list-page">
      <header className="ws-list-head">
        <div>
          <Link href="/" className="ws-back">
            ← Volver al workspace
          </Link>
          <h1>Cotizaciones</h1>
        </div>
        <Link href="/" className="ws-btn-primary">
          Nueva cotización
        </Link>
      </header>

      {quotes === null ? (
        <p className="ws-info">Cargando…</p>
      ) : quotes.length === 0 ? (
        <div className="ws-empty">
          <p className="ws-empty-title">No hay cotizaciones guardadas</p>
          <p className="ws-empty-text">Guardá una desde el menú de la cotización en el workspace.</p>
        </div>
      ) : (
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead>
              <tr>
                <th>Cotización</th>
                <th>Destino</th>
                <th className="num">Total</th>
                <th>Actualizada</th>
                <th aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {quotes.map((q) => (
                <tr key={q.id}>
                  <td className="strong">
                    <Link href={`/cotizacion/${q.id}`}>{q.label}</Link>
                  </td>
                  <td>{q.destination ?? "—"}</td>
                  <td className="num">{usd(q.totalUsd)}</td>
                  <td>{when(q.updatedAt)}</td>
                  <td className="actions">
                    <Link href={`/cotizacion/${q.id}`} className="ws-btn">
                      Abrir
                    </Link>
                    <button type="button" className="ws-btn quiet" onClick={() => remove(q)} disabled={busyId === q.id}>
                      Borrar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
