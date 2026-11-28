"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { motion, MotionConfig, useMotionTemplate, useReducedMotion, useSpring, useTransform } from "motion/react";
import { spring } from "@/lib/ui/motion";
import PaneResizer from "./PaneResizer";
import MobileShell from "./MobileShell";
import Sheet from "./Sheet";
import ShortcutsDialog from "./ShortcutsDialog";
import Presence from "@/components/motion/Presence";
import { IconSpark } from "@/components/icons";
import { deviceClass, type Detent } from "@/lib/ui/sheet";
import { installFlyOrigin } from "@/lib/ui/fly";
import { useSearchController } from "@/app/useSearchController";
import CopilotPane from "./CopilotPane";
import QuotePane from "./QuotePane";
import TopBar from "./TopBar";
import Workspace from "./Workspace";
import {
  initialLayout,
  layoutFor,
  layoutReducer,
  parseLayout,
  type LayoutState,
  type PaneLayout,
  type Preset,
} from "@/lib/ui/layout";
import { matchShortcut, shortcutKeys } from "@/lib/ui/shortcuts";
import { isMac } from "@/lib/ui/platform";
import { useTheme } from "@/lib/ui/useTheme";
import { activeOption } from "@/lib/quote/v2/selectors";
import { useAutosave } from "@/lib/quote/useAutosave";
import ClientDocument from "@/components/quote/ClientDocument";

const LAYOUT_KEY = "to-layout";

/** Ancho del viewport, actualizado al redimensionar. 1440 en el servidor. */
function useViewportWidth(): number {
  const [w, setW] = useState(1440);
  useEffect(() => {
    const read = () => setW(window.innerWidth);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return w;
}

function isEditable(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

interface Props {
  /** Cotización guardada a abrir (ruta /cotizacion/[id]). */
  quoteId?: string;
}

/**
 * Raíz del workspace de 3 zonas: Copiloto | Workspace | Cotización.
 * Orquesta el controlador de búsqueda, la máquina de layout (presets persistidos),
 * los atajos de teclado y el tema.
 */
export default function Cotizador({ quoteId }: Props) {
  const c = useSearchController();
  const vw = useViewportWidth();
  const { theme, toggleTheme } = useTheme();
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);

  // --- layout persistido -----------------------------------------------------
  const [layoutState, dispatchLayout] = useReducer(layoutReducer, undefined, initialLayout);
  const layoutReady = useRef(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LAYOUT_KEY);
      if (raw) {
        const parsed = parseLayout(JSON.parse(raw));
        dispatchLayout({ type: "SET_PRESET", preset: parsed.preset });
        if (parsed.copilot) dispatchLayout({ type: "SET_PANE", pane: "copilot", state: parsed.copilot });
        if (parsed.quote) dispatchLayout({ type: "SET_PANE", pane: "quote", state: parsed.quote });
      }
    } catch {
      /* layout por defecto */
    }
    layoutReady.current = true;
  }, []);
  useEffect(() => {
    if (!layoutReady.current) return;
    try {
      const { preset, copilot, quote } = layoutState as LayoutState;
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ preset, copilot, quote }));
    } catch {
      /* sin persistencia */
    }
  }, [layoutState]);

  const device = deviceClass(vw);
  const baseLayout = layoutFor(layoutState, vw);
  // Tablet (768–1099): el copiloto vive en una hoja inferior y la cotización es el
  // único lateral (riel o abierta; el editor solo si entra).
  const [copilotSheet, setCopilotSheet] = useState<Detent>("closed");
  const tabletQuote: PaneLayout =
    layoutState.quote === "rail"
      ? { state: "rail", width: 64 }
      : layoutState.quote === "editor" && vw >= 1000
        ? { state: "editor", width: 500 }
        : { state: "normal", width: 300 };
  const layout =
    device === "tablet"
      ? { ...baseLayout, copilot: { state: "rail" as const, width: 0 }, quote: tabletQuote }
      : baseLayout;
  const tight = vw < 1440;
  // Arrastre en vivo de un separador: el ancho sigue al puntero hasta soltar.
  const [drag, setDrag] = useState<{ pane: "copilot" | "quote"; width: number } | null>(null);
  useEffect(() => installFlyOrigin(), []);
  const save = useAutosave(c.session, c.hydrated);
  const previewing = layout.workspaceMode === "preview";
  // Preset desde el que se abrió la vista previa (para volver ahí al cerrarla).
  const presetBeforePreview = useRef<Preset>("balanced");
  const togglePreview = useCallback(() => {
    if (previewing) {
      dispatchLayout({ type: "SET_PRESET", preset: presetBeforePreview.current === "build" ? "balanced" : presetBeforePreview.current });
    } else {
      presetBeforePreview.current = layoutState.preset;
      dispatchLayout({ type: "SET_PRESET", preset: "build" });
    }
  }, [previewing, layoutState.preset]);

  // --- cotización guardada por ruta -------------------------------------------
  const [loadError, setLoadError] = useState<string | null>(null);
  const { recoverSession } = c;
  const { adopt } = save;
  useEffect(() => {
    if (!quoteId) return;
    let alive = true;
    fetch(`/api/quote/${encodeURIComponent(quoteId)}`, { cache: "no-store" })
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok || !data.quote) throw new Error(data?.error?.message ?? "No se encontró la cotización.");
        if (!alive) return;
        recoverSession(data.quote.session);
        adopt(data.quote.id, data.quote.label);
      })
      .catch((e) => alive && setLoadError(e instanceof Error ? e.message : "No se pudo abrir la cotización."));
    return () => {
      alive = false;
    };
  }, [quoteId, recoverSession, adopt]);

  // --- pedidos entre zonas ------------------------------------------------------
  const [searchRequest, setSearchRequest] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const focusCopilot = useCallback(() => {
    if (device !== "desktop") {
      setCopilotSheet("half");
      return;
    }
    if (layout.copilot.state === "rail") dispatchLayout({ type: "TOGGLE_PANE", pane: "copilot", current: "rail" });
    // Espera al render del panel abierto (setTimeout y no rAF: rAF no corre con la
    // pestaña en segundo plano).
    window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(".ws-copilot textarea, .ws-copilot input[type=text]");
      el?.focus();
    }, 30);
  }, [layout.copilot.state, device]);

  // --- atajos -------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = matchShortcut(e, { mac, inInput: isEditable(e.target) });
      if (!action) return;
      switch (action) {
        case "preset.balanced":
        case "preset.research":
        case "preset.converse":
        case "preset.build":
          dispatchLayout({ type: "SET_PRESET", preset: action.slice(7) as Preset });
          break;
        case "workspace.full":
          dispatchLayout({ type: "TOGGLE_FULL" });
          break;
        case "copilot.focus":
          focusCopilot();
          break;
        case "client.toggle":
          c.toggleClientMode();
          break;
        case "help":
          setHelpOpen((v) => !v);
          break;
        case "copilot.toggle":
          if (device === "tablet") setCopilotSheet((d) => (d === "closed" ? "half" : "closed"));
          else dispatchLayout({ type: "TOGGLE_PANE", pane: "copilot", current: layout.copilot.state });
          break;
        case "escape":
          // Cierra el copiloto si está flotando encima; lo demás maneja su propio Esc.
          if (layout.copilot.state === "overlay") dispatchLayout({ type: "SET_PANE", pane: "copilot", state: "rail" });
          setCopilotSheet("closed");
          return; // no bloquea el Esc de popovers
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac, focusCopilot, layout.copilot.state, c, device]);

  const option = activeOption(c.session);
  // El nombre es la identidad del trabajo (cliente o nombre guardado), no la ruta:
  // la ruta ya está en los tokens del pedido.
  const quoteLabel = c.session.clientName?.trim() || save.label || "Nueva cotización";

  const copilotW = drag?.pane === "copilot" ? drag.width : layout.copilot.width;
  const quoteW = drag?.pane === "quote" ? drag.width : layout.quote.width;
  // Columnas con resortes (interrumpibles: un cambio a mitad retoma desde el ancho
  // actual). Chrome no interpola grid-template-columns con 1fr, por eso no es CSS.
  const reduceMotion = useReducedMotion();
  const springOpts = { bounce: spring.panel.bounce, visualDuration: spring.panel.visualDuration };
  const copilotSpring = useSpring(copilotW, springOpts);
  const quoteSpring = useSpring(quoteW, springOpts);
  useEffect(() => {
    if (drag?.pane === "copilot" || reduceMotion) copilotSpring.jump(copilotW);
    else copilotSpring.set(copilotW);
  }, [copilotW, drag?.pane, reduceMotion, copilotSpring]);
  useEffect(() => {
    if (drag?.pane === "quote" || reduceMotion) quoteSpring.jump(quoteW);
    else quoteSpring.set(quoteW);
  }, [quoteW, drag?.pane, reduceMotion, quoteSpring]);
  const columns = useMotionTemplate`${copilotSpring}px minmax(0, 1fr) ${quoteSpring}px`;
  const PAD = 8;
  const copilotHandle = useTransform(copilotSpring, (w) => PAD + w);
  const quoteHandle = useTransform(quoteSpring, (w) => vw - PAD - w - PAD);
  const resizer = (pane: "copilot" | "quote") => (
    <PaneResizer
      pane={pane}
      tight={tight}
      width={pane === "copilot" ? copilotW : quoteW}
      left={pane === "copilot" ? copilotHandle : quoteHandle}
      onDrag={(w) => setDrag(w === null ? null : { pane, width: w })}
      onRelease={(width, velocity) => dispatchLayout({ type: "DRAG_END", pane, width, velocity })}
      onReset={() => dispatchLayout({ type: "SET_PRESET", preset: layoutState.preset })}
    />
  );

  return (
    <MotionConfig reducedMotion="user">
    <div className="ws-root" data-device={device} data-client-mode={c.session.clientMode || undefined}>
      <TopBar
        session={c.session}
        quoteLabel={option.label !== "A" ? `${quoteLabel} · ${option.label}` : quoteLabel}
        preset={layoutState.preset}
        onPreset={(p) => dispatchLayout({ type: "SET_PRESET", preset: p })}
        activity={c.activity}
        busy={c.busy}
        onCancel={() => c.cancel()}
        onEditSearch={() => setSearchRequest((n) => n + 1)}
        onIntentChange={(patch) => c.dispatch({ type: "SET_INTENT", intent: patch })}
        onIntentApply={(patch, search) => {
          c.dispatch({ type: "SET_INTENT", intent: patch });
          if (patch.passengers) c.dispatch({ type: "SET_PAX", pax: patch.passengers });
          return search ? c.searchIntent({ ...c.session.intent, ...patch }) : [];
        }}
        onRecover={(s, meta) => {
          c.recoverSession(s);
          adopt(meta.id, meta.label);
        }}
        onNewQuote={() => {
          c.dispatch({ type: "RESET" });
          adopt(null);
        }}
        saveStatus={save.status}
        currentQuoteId={save.id}
        theme={theme}
        onToggleTheme={toggleTheme}
        clientMode={c.session.clientMode}
        onToggleClientMode={c.toggleClientMode}
        mac={mac}
      />

      {loadError && <div className="error ws-load-error">{loadError}</div>}

      {device === "mobile" ? (
        <MobileShell c={c} searchRequest={searchRequest} />
      ) : (
      <motion.div className="ws-body" data-dragging={drag ? drag.pane : undefined} style={{ gridTemplateColumns: columns }}>
        {device === "desktop" && layout.copilot.state !== "overlay" && layout.copilot.state !== "floating" && resizer("copilot")}
        {device === "desktop" && resizer("quote")}
        {device === "desktop" ? (
          <CopilotPane
            c={c}
            pane={layout.copilot}
            onToggle={() => dispatchLayout({ type: "TOGGLE_PANE", pane: "copilot", current: layout.copilot.state })}
            toggleKeys={shortcutKeys("copilot.toggle", mac)}
            onSetState={(st) => dispatchLayout({ type: "SET_PANE", pane: "copilot", state: st })}
          />
        ) : (
          <div className="ws-copilot-slot" aria-hidden="true" />
        )}
        <Workspace
          c={c}
          mode={layout.workspaceMode}
          searchRequest={searchRequest}
          onFocusCopilot={focusCopilot}
          preview={previewing ? <ClientDocument session={c.session} onExit={togglePreview} /> : null}
        />
        <QuotePane
          c={c}
          pane={layout.quote}
          onToggle={() => dispatchLayout({ type: "TOGGLE_PANE", pane: "quote", current: layout.quote.state })}
          onSetState={(state) => dispatchLayout({ type: "SET_PANE", pane: "quote", state })}
          onPreview={togglePreview}
          previewing={previewing}
        />
      </motion.div>
      )}

      {device === "tablet" && (
        <>
          {copilotSheet === "closed" && (
            <button type="button" className="tb-copilot-fab glass-l4" onClick={() => setCopilotSheet("half")}>
              <span className="ws-rail-icon" data-busy={c.busy || undefined}>
                <IconSpark size={16} />
              </span>
              Copiloto
            </button>
          )}
          <Sheet label="Copiloto" detent={copilotSheet} onDetent={setCopilotSheet}>
            <CopilotPane
              c={c}
              pane={{ state: "normal", width: 0 }}
              onToggle={() => setCopilotSheet("closed")}
              toggleKeys={shortcutKeys("copilot.toggle", mac)}
            />
          </Sheet>
        </>
      )}
      <Presence open={helpOpen}>
        <ShortcutsDialog mac={mac} onClose={() => setHelpOpen(false)} />
      </Presence>
    </div>
    </MotionConfig>
  );
}
