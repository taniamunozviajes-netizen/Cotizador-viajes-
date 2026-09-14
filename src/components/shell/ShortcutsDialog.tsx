"use client";

import { useEffect, useRef } from "react";
import { SHORTCUTS } from "@/lib/ui/shortcuts";

interface Props {
  mac: boolean;
  onClose: () => void;
}

/**
 * Mapa de atajos (tecla ?). Modal SÓLIDO con velo: es un lugar para leer, no un
 * flotante sobre el trabajo. Esc o clic afuera cierra.
 */
export default function ShortcutsDialog({ mac, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="kb-scrim" onClick={onClose}>
      <div
        ref={ref}
        className="kb-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Atajos de teclado"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="kb-head">
          <h2>Atajos de teclado</h2>
          <button type="button" className="ws-btn quiet" onClick={onClose}>
            Cerrar
          </button>
        </div>
        <dl className="kb-list">
          {SHORTCUTS.map((s) => (
            <div key={s.action} className="kb-row">
              <dt>{s.label}</dt>
              <dd>
                {(mac ? s.keys.mac : s.keys.win).split(" ").map((k, i) => (
                  <kbd key={i}>{k}</kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
        <p className="kb-foot">En el copiloto: Enter envía · Shift + Enter nueva línea.</p>
      </div>
    </div>
  );
}
