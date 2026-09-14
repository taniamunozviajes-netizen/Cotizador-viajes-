"use client";

/**
 * Esqueletos con la forma REAL de lo que va a llegar (grilla de fechas, filas de
 * resultados): el ojo ya ubica dónde van a estar los precios antes de que existan.
 */

export function GridSkeleton({ rows = 7, cols = 3 }: { rows?: number; cols?: number }) {
  return (
    <div className="sk-grid" role="status" aria-label="Cargando grilla de precios">
      <div className="sk-grid-inner" data-cols={cols}>
        <span className="sk sk-corner" />
        {Array.from({ length: cols }, (_, i) => (
          <span key={`h${i}`} className="sk sk-head" />
        ))}
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="sk-row">
            <span className="sk sk-rowhead" />
            {Array.from({ length: cols }, (_, c) => (
              <span key={c} className="sk sk-cell" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function RowsSkeleton({ rows = 4, label = "Cargando resultados" }: { rows?: number; label?: string }) {
  return (
    <div className="sk-rows" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="sk-result">
          <span className="sk sk-avatar" />
          <span className="sk-lines">
            <span className="sk sk-line is-wide" />
            <span className="sk sk-line" />
          </span>
          <span className="sk sk-price" />
        </div>
      ))}
    </div>
  );
}
