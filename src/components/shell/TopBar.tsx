"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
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

const PRESET_ICON: Record<Preset, typeof IconLayoutBalanced> = {
  balanced: IconLayoutBalanced,
  research: IconLayoutResearch,
  converse: IconLayoutConverse,
  build: IconLayoutBuild,
};

/** Tokens de lectura del pedido (en F3 pasan a ser editables in situ). */
export function intentTokens(session: QuoteSessionV2): string[] {
  const i = session.intent;
  const out: string[] = [];
  if (i.route?.destinations?.length) {
    const from = i.route.origins?.join("·") || "—";
    out.push(`${from} → ${i.route.destinations.join("·")}`);
  }
  if (i.dateWindow?.start) {
    out.push(
      i.dateWindow.windowDays > 1
        ? `desde ${shortDay(i.dateWindow.start)} ±${i.dateWindow.windowDays} d`
        : shortDay(i.dateWindow.start),
    );
  }
  if (i.nightsRange) {
    const { min, max } = i.nightsRange;
    out.push(min === max ? `${min} noches` : `${min}–${max} noches`);
  }
  const p = i.passengers ?? session.pax;
  const adults = p.adults;
  const kids = p.children + p.infantsInSeat + p.infantsOnLap;
  out.push(`${adults} ${adults === 1 ? "adulto" : "adultos"}${kids ? ` · ${kids} menores` : ""}`);
  return out;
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
  onRecover: (session: unknown) => void;
  theme: Theme;
  onToggleTheme: () => void;
  mac: boolean;
}

/**
 * Barra superior única (52px). Izquierda: la cotización (abre recientes). Centro: el
 * pedido como tokens. Derecha: actividad del agente (solo mientras corre), layouts y
 * menú con lo que se usa poco (tema, configuración, atajos).
 */
export default function TopBar(props: Props) {
  const { session, quoteLabel, preset, onPreset, activity, busy, onCancel, onEditSearch, mac } = props;
  const [menu, setMenu] = useState<"none" | "quotes" | "more">("none");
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

  const tokens = intentTokens(session);
  const hasIntent = Boolean(session.intent.route?.destinations?.length);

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
        {menu === "quotes" && (
          <div className="ws-popover ws-popover-quotes" role="dialog" aria-label="Cotizaciones">
            <SavedQuotes
              variant="panel"
              session={session}
              onRecover={(s) => {
                props.onRecover(s);
                setMenu("none");
              }}
            />
            <Link href="/cotizaciones" className="ws-popover-link">
              Ver todas las cotizaciones
            </Link>
          </div>
        )}
      </div>

      <button type="button" className="ws-tokens" onClick={onEditSearch} title="Editar la búsqueda">
        {hasIntent ? (
          tokens.map((t, i) => (
            <span key={i} className="ws-token">
              {t}
            </span>
          ))
        ) : (
          <span className="ws-token is-empty">Sin pedido todavía · Nueva búsqueda</span>
        )}
      </button>

      <div className="ws-top-right">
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
        {menu === "more" && (
          <div className="ws-popover ws-popover-menu" role="menu">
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
            <Link role="menuitem" className="ws-menu-item" href="/cotizaciones">
              Cotizaciones guardadas
            </Link>
            <Link role="menuitem" className="ws-menu-item" href="/configuracion">
              Configuración
            </Link>
            <div className="ws-menu-sep" role="separator" />
            <div className="ws-menu-label">Atajos</div>
            {SHORTCUTS.filter((s) => s.action !== "escape").map((s) => (
              <div key={s.action} className="ws-menu-shortcut">
                <span>{s.label}</span>
                <kbd>{mac ? s.keys.mac : s.keys.win}</kbd>
              </div>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}
