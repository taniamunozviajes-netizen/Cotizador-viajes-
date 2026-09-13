"use client";

import { useState } from "react";
import DateField from "@/components/DateField";
import type { QuoteIntent } from "@/lib/quote/session";
import type { Pax } from "@/lib/quote/v2/types";

export type IntentField = "route" | "dates" | "nights" | "pax";

interface Props {
  field: IntentField;
  intent: QuoteIntent;
  pax: Pax;
  busy: boolean;
  /** Aplica el cambio (y opcionalmente busca). Devuelve lo que falta para buscar, si falta algo. */
  onApply: (patch: Partial<QuoteIntent>, search: boolean) => string[];
  onClose: () => void;
  /** Desplazamiento horizontal (px) para quedar debajo del token editado. */
  anchorX?: number;
}

const codes = (s: string) =>
  s
    .split(/[,\s]+/)
    .map((x) => x.trim().toUpperCase())
    .filter((x) => /^[A-Z]{3}$/.test(x));

/**
 * Edición in situ de UN campo del pedido desde la barra superior: tocás "7–10
 * noches" y cambiás solo eso, sin volver a un formulario entero.
 */
export default function IntentEditor({ field, intent, pax, busy, onApply, onClose, anchorX = 0 }: Props) {
  const p = intent.passengers ?? pax;
  const [origins, setOrigins] = useState((intent.route?.origins ?? []).join(", "));
  const [destinations, setDestinations] = useState((intent.route?.destinations ?? []).join(", "));
  const [start, setStart] = useState(intent.dateWindow?.start ?? "");
  const [windowDays, setWindowDays] = useState(intent.dateWindow?.windowDays ?? 30);
  const [nMin, setNMin] = useState(intent.nightsRange?.min ?? 7);
  const [nMax, setNMax] = useState(intent.nightsRange?.max ?? 10);
  const [adults, setAdults] = useState(p.adults);
  const [children, setChildren] = useState(p.children);
  const [infants, setInfants] = useState(p.infantsOnLap + p.infantsInSeat);
  const [missing, setMissing] = useState<string[]>([]);
  const [confirmResearch, setConfirmResearch] = useState(false);

  function patch(): Partial<QuoteIntent> {
    switch (field) {
      case "route":
        return { route: { origins: codes(origins), destinations: codes(destinations) } };
      case "dates":
        return start ? { dateWindow: { start, windowDays: Math.max(1, Math.min(60, windowDays)) } } : {};
      case "nights": {
        const a = Math.max(1, nMin);
        const b = Math.max(1, nMax);
        return { nightsRange: { min: Math.min(a, b), max: Math.max(a, b) } };
      }
      case "pax":
        return {
          passengers: {
            adults: Math.max(1, adults),
            children: Math.max(0, children),
            infantsInSeat: 0,
            infantsOnLap: Math.max(0, infants),
          },
        };
    }
  }

  const merged = { ...intent, ...patch() };
  const multi = (merged.route?.destinations?.length ?? 0) >= 2;

  function apply(search: boolean) {
    if (search && multi && !confirmResearch) {
      setConfirmResearch(true);
      return;
    }
    const miss = onApply(patch(), search);
    if (miss.length) {
      setMissing(miss);
      return;
    }
    onClose();
  }

  return (
    <div className="ws-popover ws-intent-editor" role="dialog" aria-label="Editar el pedido" style={{ left: anchorX }}>
      {field === "route" && (
        <div className="ws-field-row">
          <label className="ws-field">
            <span>Origen</span>
            <input value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="EZE, AEP" autoFocus />
          </label>
          <label className="ws-field">
            <span>Destinos</span>
            <input value={destinations} onChange={(e) => setDestinations(e.target.value)} placeholder="GIG, SSA, GRU" />
          </label>
        </div>
      )}
      {field === "dates" && (
        <div className="ws-field-row">
          <div className="ws-field">
            <DateField label="Salida desde" value={start} onChange={setStart} />
          </div>
          <label className="ws-field ws-field-sm">
            <span>Ventana (días)</span>
            <input type="number" min={1} max={60} value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))} />
          </label>
        </div>
      )}
      {field === "nights" && (
        <div className="ws-field-row">
          <label className="ws-field ws-field-sm">
            <span>Mínimo</span>
            <input type="number" min={1} max={60} value={nMin} onChange={(e) => setNMin(Number(e.target.value))} autoFocus />
          </label>
          <label className="ws-field ws-field-sm">
            <span>Máximo</span>
            <input type="number" min={1} max={60} value={nMax} onChange={(e) => setNMax(Number(e.target.value))} />
          </label>
        </div>
      )}
      {field === "pax" && (
        <div className="ws-field-row">
          <label className="ws-field ws-field-sm">
            <span>Adultos</span>
            <input type="number" min={1} max={9} value={adults} onChange={(e) => setAdults(Number(e.target.value))} autoFocus />
          </label>
          <label className="ws-field ws-field-sm">
            <span>Niños</span>
            <input type="number" min={0} max={9} value={children} onChange={(e) => setChildren(Number(e.target.value))} />
          </label>
          <label className="ws-field ws-field-sm">
            <span>Bebés</span>
            <input type="number" min={0} max={9} value={infants} onChange={(e) => setInfants(Number(e.target.value))} />
          </label>
        </div>
      )}

      {missing.length > 0 && <p className="ws-editor-note is-warn">Para buscar falta: {missing.join(" y ")}.</p>}
      {confirmResearch && (
        <p className="ws-editor-note">
          Con {merged.route?.destinations?.length} destinos se corre la comparación (el bot): tarda cerca de un minuto y
          consume búsquedas pagas.
        </p>
      )}

      <div className="ws-editor-actions">
        <button type="button" className="ws-btn quiet" onClick={onClose}>
          Cancelar
        </button>
        <button type="button" className="ws-btn" onClick={() => apply(false)}>
          Aplicar
        </button>
        <button type="button" className="ws-btn-primary" onClick={() => apply(true)} disabled={busy}>
          {confirmResearch ? "Confirmar y comparar" : multi ? "Aplicar y comparar" : "Aplicar y buscar"}
        </button>
      </div>
    </div>
  );
}
