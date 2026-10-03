"use client";

import Orb, { type OrbPhase } from "@/components/motion/Orb";

/**
 * Esqueletos con la forma REAL de lo que va a llegar (grilla de fechas, filas de
 * resultados): el ojo ya ubica dónde van a estar los precios antes de que existan.
 *
 * El orbe se suma sin reemplazarlos: contestan preguntas distintas. El esqueleto
 * dice DÓNDE va a estar el precio; el orbe, POR QUÉ todavía no está. Va decorativo
 * porque el esqueleto ya se anuncia con `role="status"` — si no, se leería dos veces.
 */

export function GridSkeleton({ rows = 7, cols = 3, phase = "buscando" }: { rows?: number; cols?: number; phase?: OrbPhase }) {
  return (
    <div className="sk-grid" role="status" aria-label="Cargando grilla de precios">
      <div className="sk-orb">
        <Orb phase={phase} size={20} decorative />
      </div>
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

export function RowsSkeleton({
  rows = 4,
  label = "Cargando resultados",
  phase = "buscando",
}: { rows?: number; label?: string; phase?: OrbPhase }) {
  return (
    <div className="sk-rows" role="status" aria-label={label}>
      <div className="sk-orb">
        <Orb phase={phase} size={20} decorative />
      </div>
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
