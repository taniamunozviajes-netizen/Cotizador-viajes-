"use client";

import { useEffect, useId, useMemo, useRef } from "react";
import type { StructureRisk, TripStructure } from "@/lib/flights/tripStructure";
import { riskTone, toneClass } from "@/lib/ui/offerInsights";
import { usd } from "@/lib/ui/money";

interface Props {
  structure: TripStructure | null; // null = cerrado
  onConfirm: () => void;
  onCancel: () => void;
}

const SEVERITY_ORDER: Record<StructureRisk["severity"], number> = {
  high: 0,
  warn: 1,
  info: 2,
};

function riskBadge(severity: StructureRisk["severity"]): string {
  switch (severity) {
    case "high":
      return "Alto";
    case "warn":
      return "Atención";
    default:
      return "Info";
  }
}

/**
 * Diálogo de confirmación de riesgos para combinaciones de vuelos (dos one-way,
 * tramos sin verificar, etc.). Modal sólido con velo: el vendedor debe acusar
 * recibo explícitamente antes de meter la opción en la cotización.
 */
export default function RisksDialog({ structure, onConfirm, onCancel }: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  // ponytail: ordenamiento determinista en cliente; si el motor ya los entrega ordenados, alcanza con structure.risks directo.
  const sortedRisks = useMemo(() => {
    if (!structure) return [];
    return [...structure.risks].sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    );
  }, [structure]);

  useEffect(() => {
    if (!structure) return;

    // Acción segura: el foco inicial va a Cancelar.
    cancelBtnRef.current?.focus();

    // ponytail: trampa de foco básica con querySelector en keydown; si el diálogo suma inputs, evaluar inert nativo.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
        return;
      }

      if (e.key === "Tab") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusable = dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [structure, onCancel]);

  if (!structure) return null;

  const tickets = structure.conditions.tickets;
  const carriers = structure.conditions.carriers;
  const saving = structure.savingUsd;

  return (
    <div className="ws-risks-scrim" onClick={onCancel}>
      <div
        ref={dialogRef}
        className="ws-risks-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ws-risks-head">
          <h2 id={titleId} className="ws-risks-title">
            Esta combinación tiene riesgos
          </h2>
        </div>

        <div className="ws-risks-meta">
          <div className="ws-risks-price-line">
            <span className="ws-risks-total">{usd(structure.totalUsd)}</span>
            {saving !== null && (
              <span className="ws-risks-saving">
                {saving < 0
                  ? `Ahorra ${usd(Math.abs(saving))} vs. ida y vuelta`
                  : saving > 0
                    ? `${usd(saving)} más que ida y vuelta`
                    : "Mismo precio que ida y vuelta"}
              </span>
            )}
          </div>
          <div className="ws-risks-conditions">
            <span>{tickets === 1 ? "1 ticket" : `${tickets} tickets separados`}</span>
            <span className="ws-risks-sep" aria-hidden="true">·</span>
            <span>{carriers.length > 0 ? carriers.join(", ") : "Aerolínea no especificada"}</span>
          </div>
        </div>

        {!structure.sellable && (
          <div className="ws-risks-unsellable" role="alert">
            <strong className="ws-risks-unsellable-title">Combinación no vendible</strong>
            <p className="ws-risks-unsellable-msg">
              Al menos un tramo no se pudo verificar con el proveedor. El precio es solo de referencia.
            </p>
          </div>
        )}

        <ul className="ws-risks-list">
          {sortedRisks.map((risk, i) => {
            const tone = riskTone(risk.severity);
            const cls = toneClass(tone);
            return (
              <li key={`${risk.code}-${i}`} className={`ws-risks-item ${cls}`}>
                <span className="ws-risks-badge">{riskBadge(risk.severity)}</span>
                <span className="ws-risks-msg">{risk.message}</span>
              </li>
            );
          })}
        </ul>

        <div className="ws-risks-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="ws-btn"
            onClick={onCancel}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="ws-btn-primary"
            onClick={onConfirm}
          >
            Entiendo los riesgos, agregar
          </button>
        </div>
      </div>
    </div>
  );
}
