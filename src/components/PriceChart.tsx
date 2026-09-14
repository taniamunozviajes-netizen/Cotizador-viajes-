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
  return `US$ ${Math.round(n).toLocaleString("es-AR")}`;
}

export default function PriceChart({ items, title }: { items: Item[]; title?: string }) {
  const priced = items.filter((i) => Number.isFinite(i.usd) && i.usd > 0);
  if (priced.length === 0) return null;
  const max = Math.max(...priced.map((i) => i.usd));
  const min = Math.min(...priced.map((i) => i.usd));

  return (
    <div className="pc">
      {title && <span className="pc-title">{title}</span>}
      <div className="pc-rows">
        {priced.map((i, k) => {
          const cheapest = i.usd === min;
          const pct = Math.max(6, Math.round((i.usd / max) * 100));
          const delta = Math.round(i.usd - min);
          return (
            <div key={`${i.label}-${k}`} className="pc-row" data-cheapest={cheapest || undefined}>
              <div className="pc-label">
                <span className="pc-name">{i.label}</span>
                {i.note && <span className="pc-note">{i.note}</span>}
              </div>
              <div className="pc-bar-wrap">
                <div className="pc-track">
                  {/* ancho dinámico: único estilo inline permitido */}
                  <div className="pc-bar" style={{ width: `${pct}%` }} />
                </div>
                <span className="pc-price">{usd(i.usd)}</span>
                <span className="pc-delta">{delta > 0 ? `+${usd(delta)}` : "más barato"}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
