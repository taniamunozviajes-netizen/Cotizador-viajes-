"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { fade } from "@/lib/ui/motion";
import type { SaveStatus } from "@/lib/quote/useAutosave";
import SavedQuotes from "@/components/SavedQuotes";
import {
  IconLayoutBalanced,
  IconLayoutBuild,
  IconLayoutConverse,
  IconLayoutResearch,
  IconMore,
  IconStop,
} from "@/components/icons";
import { PRESETS, type Preset } from "@/lib/ui/layout";
import { SHORTCUTS } from "@/lib/ui/shortcuts";
import type { Theme } from "@/lib/ui/useTheme";
import type { QuoteSessionV2 } from "@/lib/quote/v2/types";
import { shortDay } from "@/lib/quote/v2/items";
import type { QuoteIntent } from "@/lib/quote/session";
import { constraintChips } from "@/lib/quote/constraints";
import IntentEditor, { type IntentField } from "./IntentEditor";

const PRESET_ICON: Record<Preset, typeof IconLayoutBalanced> = {
  balanced: IconLayoutBalanced,
  research: IconLayoutResearch,
  converse: IconLayoutConverse,
  build: IconLayoutBuild,
};

export interface IntentToken {
  field: IntentField;
  label: string;
}

/** El pedido como tokens editables (cada uno abre la edición de SU campo). */
export function intentTokens(session: QuoteSessionV2): IntentToken[] {
  const i = session.intent;
  const out: IntentToken[] = [];
  // Coma y no "·": en la barra el punto medio se perdía y se leía "AEPEZE".
  const from = i.route?.origins?.join(", ") || "—";
  const to = i.route?.destinations?.length ? i.route.destinations.join(", ") : "¿destino?";
  out.push({ field: "route", label: `${from} → ${to}` });
  out.push({
    field: "dates",
    label: i.dateWindow?.start
      ? i.dateWindow.windowDays > 1
        ? `desde ${shortDay(i.dateWindow.start)} ±${i.dateWindow.windowDays} d`
        : shortDay(i.dateWindow.start)
      : "¿fecha?",
  });
  if (i.nightsRange) {
    const { min, max } = i.nightsRange;
    out.push({ field: "nights", label: min === max ? `${min} noches` : `${min}–${max} noches` });
  } else {
    out.push({ field: "nights", label: "¿noches?" });
  }
  const p = i.passengers ?? session.pax;
  const kids = p.children + p.infantsInSeat + p.infantsOnLap;
  out.push({ field: "pax", label: `${p.adults} ${p.adults === 1 ? "adulto" : "adultos"}${kids ? ` · ${kids} menores` : ""}` });
  return out;
}

const SAVE_TEXT: Record<SaveStatus, string> = {
  idle: "",
  pending: "Sin guardar",
  saving: "Guardando…",
  saved: "Guardado",
  error: "No se pudo guardar",
};

/** Estado del autoguardado, discreto: solo texto (sin color salvo el error). */
function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === "idle") return null;
  return (
    <span className="ws-save" data-status={status} role="status">
      {SAVE_TEXT[status]}
    </span>
  );
}

interface Props {
  session: QuoteSessionV2;
  quoteLabel: string;
  preset: Preset;
  onPreset: (p: Preset) => void;
  activity: string | null;
  busy: boolean;
  onCancel: () => void;
  onEditSearch: () => void;
  /** Aplica un cambio del pedido; con `search` además busca. Devuelve lo que falta. */
  onIntentApply: (patch: Partial<QuoteIntent>, search: boolean) => string[];
  onIntentChange: (patch: Partial<QuoteIntent>) => void;
  onRecover: (session: unknown, meta: { id: string; label: string }) => void;
  onNewQuote: () => void;
  saveStatus: SaveStatus;
  currentQuoteId: string | null;
  theme: Theme;
  onToggleTheme: () => void;
  clientMode: boolean;
  onToggleClientMode: () => void;
  mac: boolean;
}

/**
 * Barra superior única (52px). Izquierda: la cotización (abre recientes). Centro: el
 * pedido como tokens. Derecha: actividad del agente (solo mientras corre), layouts y
 * menú con lo que se usa poco (tema, configuración, atajos).
 */
export default function TopBar(props: Props) {
  const { session, quoteLabel, preset, onPreset, activity, busy, onCancel, onEditSearch, mac } = props;
  const [menu, setMenu] = useState<"none" | "quotes" | "more" | IntentField>("none");
  // Posición horizontal del token que se está editando (el editor se ancla debajo).
  const [anchorX, setAnchorX] = useState(0);
  const barRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (menu === "none") return;
    const onDown = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setMenu("none");
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu("none");
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  // Al terminar una operación del agente queda un "Listo" breve (el estado no desaparece de golpe).
  const [doneText, setDoneText] = useState<string | null>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) {
      wasBusy.current = true;
      setDoneText(null);
      return;
    }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    setDoneText("Listo");
    const t = window.setTimeout(() => setDoneText(null), 1600);
    return () => window.clearTimeout(t);
  }, [busy]);

  const tokens = intentTokens(session);
  const hasIntent = Boolean(session.intent.route?.destinations?.length || session.intent.dateWindow?.start);
  const chips = constraintChips(session.intent);
  const editing = tokens.find((t) => t.field === menu)?.field;

  return (
    <header className="ws-topbar" ref={barRef}>
      <div className="ws-top-left">
        <span className="ws-brand" aria-label="Travel One">
          T1
        </span>
        <button
          type="button"
          className="ws-quote-name"
          aria-haspopup="dialog"
          aria-expanded={menu === "quotes"}
          onClick={() => setMenu((m) => (m === "quotes" ? "none" : "quotes"))}
        >
          <span className="ws-quote-title">{quoteLabel}</span>
          <span className="ws-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        <SaveIndicator status={props.saveStatus} />
        <AnimatePresence>
        {menu === "quotes" && (
          <motion.div
            className="ws-popover ws-popover-quotes"
            role="dialog"
            aria-label="Cotizaciones"
            exit={{ opacity: 0, y: -4 }}
            transition={fade.out}
          >
            <button
              type="button"
              className="ws-btn ws-new-quote"
              onClick={() => {
                props.onNewQuote();
                setMenu("none");
              }}
            >
              Nueva cotización
            </button>
            <SavedQuotes
              currentId={props.currentQuoteId}
              onRecover={(s, meta) => {
                props.onRecover(s, meta);
                setMenu("none");
              }}
              onDeleted={(id) => id === props.currentQuoteId && props.onNewQuote()}
            />
            <Link href="/cotizaciones" className="ws-popover-link">
              Ver todas las cotizaciones
            </Link>
          </motion.div>
        )}
        </AnimatePresence>
      </div>

      <div className="ws-intent">
        {hasIntent ? (
          <div className="ws-tokens" role="group" aria-label="Pedido del cliente">
            {tokens.map((t) => (
              <button
                key={t.field}
                type="button"
                className="ws-token"
                aria-expanded={menu === t.field}
                onClick={(e) => {
                  setAnchorX(e.currentTarget.offsetLeft);
                  setMenu((m) => (m === t.field ? "none" : t.field));
                }}
                title="Editar"
              >
                {t.label}
              </button>
            ))}
          </div>
        ) : (
          <button type="button" className="ws-token is-empty" onClick={onEditSearch}>
            Sin pedido todavía · Nueva búsqueda
          </button>
        )}
        {chips.length > 0 && (
          <div className="ws-chips" role="list" aria-label="Restricciones del cliente">
            {chips.map((chip) => (
              <span key={chip.id} className="ws-chip" role="listitem">
                {chip.label}
                <button
                  type="button"
                  className="ws-chip-x"
                  aria-label={`Quitar restricción: ${chip.label}`}
                  onClick={() => props.onIntentChange(chip.remove(session.intent))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {editing && (
          <IntentEditor
            key={editing}
            anchorX={anchorX}
            field={editing}
            intent={session.intent}
            pax={session.pax}
            busy={busy}
            onApply={props.onIntentApply}
            onClose={() => setMenu("none")}
          />
        )}
      </div>

      <div className="ws-top-right">
        {props.clientMode && (
          <button type="button" className="ws-client-pill" onClick={props.onToggleClientMode} title="Salir del modo cliente">
            Modo cliente
          </button>
        )}
        {!busy && doneText && (
          <span className="ws-activity" data-done role="status">
            <span className="ws-activity-dot" aria-hidden="true" />
            <span className="ws-activity-text">{doneText}</span>
          </span>
        )}
        {busy && activity && (
          <span className="ws-activity" role="status">
            <span className="ws-activity-dot" aria-hidden="true" />
            <span className="ws-activity-text">{activity}</span>
            <button type="button" className="ws-stop" onClick={onCancel}>
              <IconStop size={14} />
              Detener
            </button>
          </span>
        )}

        <div className="ws-presets" role="radiogroup" aria-label="Distribución del espacio">
          {PRESETS.map((p, i) => {
            const Icon = PRESET_ICON[p.id];
            const keys = SHORTCUTS.find((s) => s.action === `preset.${p.id}`)?.keys;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={preset === p.id}
                aria-label={p.label}
                title={`${p.label} — ${p.hint} (${mac ? keys?.mac : keys?.win})`}
                className="ws-preset"
                data-index={i}
                onClick={() => onPreset(p.id)}
              >
                <Icon size={18} />
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="ws-icon-btn"
          aria-label="Más opciones"
          aria-haspopup="menu"
          aria-expanded={menu === "more"}
          onClick={() => setMenu((m) => (m === "more" ? "none" : "more"))}
        >
          <IconMore />
        </button>
        <AnimatePresence>
        {menu === "more" && (
          <motion.div
            className="ws-popover ws-popover-menu"
            role="menu"
            exit={{ opacity: 0, y: -4 }}
            transition={fade.out}
          >
            <button
              type="button"
              role="menuitem"
              className="ws-menu-item"
              onClick={() => {
                props.onToggleTheme();
                setMenu("none");
              }}
            >
              {props.theme === "dark" ? "Tema claro" : "Tema oscuro"}
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={props.clientMode}
              className="ws-menu-item"
              onClick={() => {
                props.onToggleClientMode();
                setMenu("none");
              }}
            >
              {props.clientMode ? "✓ Modo cliente (oculta margen)" : "Modo cliente (oculta margen)"}
            </button>
            <Link role="menuitem" className="ws-menu-item" href="/cotizaciones">
              Cotizaciones guardadas
            </Link>
            <Link role="menuitem" className="ws-menu-item" href="/configuracion">
              Configuración
            </Link>
            <div className="ws-menu-sep" role="separator" />
            <div className="ws-menu-label">Atajos · tocá ? para verlos todos</div>
            {SHORTCUTS.filter((s) => s.action !== "escape").map((s) => (
              <div key={s.action} className="ws-menu-shortcut">
                <span>{s.label}</span>
                <kbd>{mac ? s.keys.mac : s.keys.win}</kbd>
              </div>
            ))}
          </motion.div>
        )}
        </AnimatePresence>
      </div>
    </header>
  );
}
