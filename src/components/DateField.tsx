"use client";

import { useEffect, useRef, useState } from "react";

const DOW = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];
const MONTHS_SHORT = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sep", "oct", "nov", "dic",
];

/** Fecha de hoy en YYYY-MM-DD (hora local). */
function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Parte una fecha YYYY-MM-DD en [año, mes(1-12), día]. */
function parts(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split("-").map(Number);
  return [y, m, d];
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** Etiqueta corta amable: "vie 15 sep 2026". */
function formatLabel(dateStr: string): string {
  const [y, m, d] = parts(dateStr);
  const dow = new Date(y, m - 1, d).getDay();
  return `${DOW[dow]} ${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

interface Props {
  id?: string;
  label: string;
  /** Valor YYYY-MM-DD o "" si vacío. */
  value: string;
  onChange: (value: string) => void;
  /** Fecha mínima seleccionable (YYYY-MM-DD). Default: hoy. */
  min?: string;
  disabled?: boolean;
  placeholder?: string;
}

/**
 * Campo de fecha con calendario emergente propio (reemplaza el <input type="date">
 * nativo, feo y poco fluido). Mismo lenguaje visual monocromático del cotizador.
 * Mantiene el contrato simple: value/onChange en formato YYYY-MM-DD.
 */
export default function DateField({
  id,
  label,
  value,
  onChange,
  min,
  disabled,
  placeholder = "Elegí una fecha",
}: Props) {
  const minDate = min ?? todayStr();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Mes visible en el popover: el del valor, o el del mínimo, o el actual.
  const initial = value || minDate || todayStr();
  const [view, setView] = useState<{ y: number; m: number }>(() => {
    const [y, m] = parts(initial);
    return { y, m };
  });

  // Al abrir, reposicionar la vista sobre el valor/mínimo actual.
  useEffect(() => {
    if (open) {
      const [y, m] = parts(value || minDate || todayStr());
      setView({ y, m });
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cerrar al click afuera / Escape.
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function shiftMonth(delta: number) {
    setView((v) => {
      const idx = v.m - 1 + delta;
      const y = v.y + Math.floor(idx / 12);
      const m = ((idx % 12) + 12) % 12 + 1;
      return { y, m };
    });
  }

  function pick(dateStr: string) {
    onChange(dateStr);
    setOpen(false);
  }

  const totalDays = daysInMonth(view.y, view.m);
  const firstDow = new Date(view.y, view.m - 1, 1).getDay();
  const today = todayStr();

  const cells: React.ReactNode[] = [];
  for (let i = 0; i < firstDow; i++) {
    cells.push(<div key={`pad-${i}`} className="dp-day empty" aria-hidden />);
  }
  for (let dn = 1; dn <= totalDays; dn++) {
    const dateStr = `${view.y}-${String(view.m).padStart(2, "0")}-${String(dn).padStart(2, "0")}`;
    const isDisabled = dateStr < minDate;
    const isSelected = dateStr === value;
    const isToday = dateStr === today;
    cells.push(
      <button
        key={dateStr}
        type="button"
        className={`dp-day ${isSelected ? "selected" : ""} ${isToday ? "today" : ""}`}
        disabled={isDisabled}
        onClick={() => pick(dateStr)}
      >
        {dn}
      </button>,
    );
  }

  const labelId = id ? `${id}-label` : undefined;

  return (
    <div className="dp" ref={wrapRef}>
      {label && (
        <span id={labelId} className="dp-label">
          {label}
        </span>
      )}
      <button
        id={id}
        type="button"
        className={`dp-trigger ${value ? "" : "placeholder"}`}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={labelId}
        aria-label={labelId ? undefined : label}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3.5v3M16 3.5v3" /></svg>
        <span className="dp-value">{value ? formatLabel(value) : placeholder}</span>
      </button>

      {open && !disabled && (
        <div className="dp-pop" role="dialog" aria-modal="true" aria-label={label || "Calendario"}>
          <div className="dp-pop-head">
            <button type="button" className="dp-nav" onClick={() => shiftMonth(-1)} aria-label="Mes anterior">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15 6l-6 6 6 6" /></svg>
            </button>
            <span className="dp-title">{MONTHS[view.m - 1]} {view.y}</span>
            <button type="button" className="dp-nav" onClick={() => shiftMonth(1)} aria-label="Mes siguiente">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
            </button>
          </div>
          <div className="dp-dow">
            {DOW.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="dp-grid">{cells}</div>
        </div>
      )}
    </div>
  );
}
