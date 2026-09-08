"use client";

/**
 * PriceChart — gráfico de barras de precios (recurso gráfico que FUNDAMENTA a la IA).
 *
 * Puro y determinista: dibuja los NÚMEROS REALES del motor (no los inventa la IA).
 * La IA razona/recomienda en texto; este gráfico respalda visualmente esa
 * recomendación (la barra más barata resaltada, deltas vs la más barata). Sin
 * librerías externas (CSP de la app): barras con CSS + tokens de tema.
 */

interface Item {
  label: string;
  usd: number;
  /** Nota corta bajo la etiqueta (ej. "directo · 18h"). */
  note?: string;
}

function usd(n: number) {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

export default function PriceChart({ items, title }: { items: Item[]; title?: string }) {
  const priced = items.filter((i) => Number.isFinite(i.usd) && i.usd > 0);
  if (priced.length === 0) return null;
  const max = Math.max(...priced.map((i) => i.usd));
  const min = Math.min(...priced.map((i) => i.usd));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {title && (
        <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
          {title}
        </span>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
        {priced.map((i, k) => {
          const cheapest = i.usd === min;
          const pct = Math.max(6, Math.round((i.usd / max) * 100));
          const delta = Math.round(i.usd - min);
          return (
            <div key={`${i.label}-${k}`} style={{ display: "grid", gridTemplateColumns: "minmax(72px, 96px) 1fr", gap: 8, alignItems: "center" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {i.label}
                </div>
                {i.note && (
                  <div style={{ fontSize: 10, color: "var(--text-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {i.note}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <div style={{ flex: 1, height: 18, background: "var(--surface-2)", borderRadius: 6, overflow: "hidden", minWidth: 40 }}>
                  <div
                    style={{
                      width: `${pct}%`,
                      height: "100%",
                      borderRadius: 6,
                      background: cheapest ? "var(--success, #2a9d5c)" : "var(--accent, #4b9fff)",
                      opacity: cheapest ? 1 : 0.55,
                      transition: "width .3s ease",
                    }}
                  />
                </div>
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)", whiteSpace: "nowrap", fontFeatureSettings: '"tnum"' }}>
                  {usd(i.usd)}
                </span>
                {delta > 0 && (
                  <span style={{ fontSize: 10, color: "var(--text-3)", whiteSpace: "nowrap" }}>+{usd(delta)}</span>
                )}
                {cheapest && (
                  <span className="badge" style={{ background: "var(--success-soft)", color: "var(--success)", fontSize: 10 }}>
                    + barato
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
