/**
 * Máquina de layout del workspace de 3 zonas: Copiloto | Workspace | Cotización.
 *
 * Decisiones (AUDITORIA-DISENO-WORKSPACE.md §7):
 *  - Estados DISCRETOS con contenido diseñado para cada uno, nunca anchos arbitrarios.
 *  - Anchos en px con tope; el workspace es el único `1fr`.
 *  - Nada cambia de tamaño sin una acción del usuario (esto es un reducer de acciones).
 *  - Invariantes: workspace ≥ 600px cuando la pantalla lo permite, copiloto ≤ 480px,
 *    la cotización nunca se oculta (como mínimo queda su riel con el total).
 * PURO: sin DOM. El shell le pasa el ancho del viewport.
 */

export type Preset = "balanced" | "research" | "converse" | "build";
export type PaneState = "rail" | "compact" | "normal" | "wide" | "editor" | "overlay" | "floating";
export type WorkspaceMode = "normal" | "preview" | "full";
export type Pane = "copilot" | "quote";

export interface LayoutState {
  preset: Preset;
  /** Workspace a pantalla completa (los laterales pasan a riel). */
  full: boolean;
  /** Ajustes manuales sobre el preset (se limpian al elegir un preset). */
  copilot?: PaneState;
  quote?: PaneState;
}

export interface PaneLayout {
  state: PaneState;
  /** Ancho de la COLUMNA en px. Un overlay ocupa la columna de riel y flota encima. */
  width: number;
  /** Ancho del panel flotante cuando `state === "overlay"`. */
  overlayWidth?: number;
}

export interface Layout {
  copilot: PaneLayout;
  quote: PaneLayout;
  workspaceMode: WorkspaceMode;
  /** Ancho que le queda al workspace (informativo, para tests y container queries). */
  workspaceWidth: number;
}

export const PRESETS: { id: Preset; label: string; hint: string }[] = [
  { id: "balanced", label: "Equilibrado", hint: "Copiloto, workspace y cotización" },
  { id: "research", label: "Investigar", hint: "Más lugar para grillas y tablas" },
  { id: "converse", label: "Conversar", hint: "Copiloto amplio" },
  { id: "build", label: "Armar", hint: "La cotización al frente" },
];

export const RAIL_COPILOT = 56;
export const RAIL_QUOTE = 64;
export const GAP = 8;
export const MIN_WORKSPACE = 600;
export const MAX_COPILOT = 640;
const OVERLAY_WIDTH = 360;

/** Anchos por estado. `tight` = viewports medianos (1280–1439). */
function widthFor(pane: Pane, state: PaneState, tight: boolean): number {
  switch (state) {
    case "rail":
    case "overlay":
    case "floating":
      return pane === "copilot" ? RAIL_COPILOT : RAIL_QUOTE;
    case "compact":
      return 280;
    case "normal":
      return tight ? 300 : 320;
    case "wide":
      return tight ? 400 : 440;
    case "editor":
      return tight ? 520 : 560;
  }
}

const PRESET_STATES: Record<Preset, { copilot: PaneState; quote: PaneState; mode: WorkspaceMode }> = {
  balanced: { copilot: "normal", quote: "normal", mode: "normal" },
  research: { copilot: "rail", quote: "compact", mode: "normal" },
  converse: { copilot: "wide", quote: "rail", mode: "normal" },
  build: { copilot: "rail", quote: "editor", mode: "preview" },
};

/** Cadena de degradación de cada lateral cuando no entra el workspace mínimo. */
const QUOTE_DEGRADE: Partial<Record<PaneState, PaneState>> = {
  editor: "normal",
  wide: "normal",
  normal: "compact",
  compact: "rail",
};
const COPILOT_DEGRADE: Partial<Record<PaneState, PaneState>> = {
  wide: "normal",
  editor: "normal",
  normal: "overlay",
  compact: "overlay",
};

export function initialLayout(): LayoutState {
  return { preset: "balanced", full: false };
}

/** Layout efectivo para un estado y un ancho de viewport. */
export function layoutFor(s: LayoutState, viewportWidth: number): Layout {
  const base = PRESET_STATES[s.preset];
  let copilot: PaneState = s.full ? "rail" : (s.copilot ?? base.copilot);
  let quote: PaneState = s.full ? "rail" : (s.quote ?? base.quote);
  const mode: WorkspaceMode = s.full ? "full" : base.mode;
  const tight = viewportWidth < 1440;

  // Por debajo de 1280 el copiloto flota encima en vez de empujar. Arranca cerrado:
  // solo flota si el vendedor lo abrió a mano (override), nunca por el preset.
  if (viewportWidth < 1280 && (copilot === "normal" || copilot === "wide" || copilot === "compact")) {
    copilot = s.copilot && !s.full ? "overlay" : "rail";
  }

  const chrome = GAP * 4; // padding exterior + 2 separadores
  const available = (c: PaneState, q: PaneState) =>
    viewportWidth - chrome - widthFor("copilot", c, tight) - widthFor("quote", q, tight);

  // Degradar hasta que el workspace entre (primero la cotización grande, después el
  // copiloto, y la cotización como último recurso a riel). Nunca se oculta nada.
  // Excepción: si el vendedor abrió el editor a mano (y no tocó el copiloto), lo que
  // pidió es la cotización grande: cede el copiloto (a riel) antes que el editor.
  const editorAsked = !s.full && (s.quote === "editor" || s.quote === "wide") && !s.copilot;
  for (let guard = 0; guard < 8 && available(copilot, quote) < MIN_WORKSPACE; guard++) {
    if (editorAsked && copilot !== "rail" && copilot !== "overlay") copilot = "rail";
    else if (quote === "editor" || quote === "wide") quote = QUOTE_DEGRADE[quote]!;
    else if (COPILOT_DEGRADE[copilot]) copilot = COPILOT_DEGRADE[copilot]!;
    else if (QUOTE_DEGRADE[quote]) quote = QUOTE_DEGRADE[quote]!;
    else break;
  }

  const copilotWidth = Math.min(MAX_COPILOT, widthFor("copilot", copilot, tight));
  return {
    copilot: {
      state: copilot,
      width: copilotWidth,
      overlayWidth: copilot === "overlay" ? OVERLAY_WIDTH : copilot === "floating" ? Math.min(480, viewportWidth - 32) : undefined,
    },
    quote: { state: quote, width: widthFor("quote", quote, tight) },
    workspaceMode: mode,
    workspaceWidth: available(copilot, quote),
  };
}

export type LayoutAction =
  | { type: "SET_PRESET"; preset: Preset }
  | { type: "TOGGLE_FULL" }
  | { type: "SET_PANE"; pane: Pane; state: PaneState }
  /** `current` = estado EFECTIVO que ve el usuario (depende del viewport). */
  | { type: "TOGGLE_PANE"; pane: Pane; current?: PaneState }
  | { type: "DRAG_END"; pane: Pane; width: number; velocity: number };

/** Estados a los que puede "caer" un arrastre, en orden de ancho. */
const SNAP: Record<Pane, PaneState[]> = {
  copilot: ["rail", "normal", "wide", "editor"],
  quote: ["rail", "compact", "normal", "editor"],
};

/**
 * Proyección de momentum (skill apple-design): hacia dónde va el gesto, no dónde
 * se soltó. `velocity` en px/s (positivo = agranda). Devuelve el estado más cercano.
 */
export function snapPane(pane: Pane, width: number, velocity: number, tight = false): PaneState {
  const decel = 0.99;
  const projected = width + ((velocity / 1000) * decel) / (1 - decel);
  let best: PaneState = SNAP[pane][0];
  let bestDist = Infinity;
  for (const st of SNAP[pane]) {
    const d = Math.abs(widthFor(pane, st, tight) - projected);
    if (d < bestDist) {
      best = st;
      bestDist = d;
    }
  }
  return best;
}

/** Límites del arrastre de un lateral (px): del riel al estado más ancho. */
export function dragBounds(pane: Pane, tight = false): { min: number; max: number } {
  const states = SNAP[pane];
  return {
    min: widthFor(pane, states[0], tight),
    max: Math.min(pane === "copilot" ? MAX_COPILOT : Infinity, widthFor(pane, states[states.length - 1], tight)),
  };
}

/**
 * Resistencia elástica fuera de los límites (como un scroll al pasarse): el panel
 * sigue al dedo, pero cada vez menos. Dentro de los límites devuelve el valor tal cual.
 */
export function rubberband(value: number, min: number, max: number, k = 0.55): number {
  const over = (d: number) => (1 - 1 / ((d * k) / 120 + 1)) * 120;
  if (value < min) return min - over(min - value);
  if (value > max) return max + over(value - max);
  return value;
}

/** Estado "abierto" por defecto de un lateral según el preset. */
function openStateFor(pane: Pane, preset: Preset): PaneState {
  const st = PRESET_STATES[preset][pane];
  if (st !== "rail") return st;
  return pane === "copilot" ? "normal" : "normal";
}

export function layoutReducer(s: LayoutState, a: LayoutAction): LayoutState {
  switch (a.type) {
    case "SET_PRESET":
      return { preset: a.preset, full: false };
    case "TOGGLE_FULL":
      return { ...s, full: !s.full };
    case "SET_PANE":
      return { ...s, full: false, [a.pane]: a.state };
    case "TOGGLE_PANE": {
      const current = a.current ?? (s.full ? "rail" : (s[a.pane] ?? PRESET_STATES[s.preset][a.pane]));
      const next = current === "rail" ? openStateFor(a.pane, s.preset) : "rail";
      return { ...s, full: false, [a.pane]: next };
    }
    case "DRAG_END":
      return { ...s, full: false, [a.pane]: snapPane(a.pane, a.width, a.velocity) };
    default:
      return s;
  }
}

const PRESET_IDS = new Set<Preset>(["balanced", "research", "converse", "build"]);
const PANE_STATES = new Set<PaneState>(["rail", "compact", "normal", "wide", "editor", "overlay", "floating"]);

/** Lee un estado persistido sin confiar en él. */
export function parseLayout(raw: unknown): LayoutState {
  if (typeof raw !== "object" || raw === null) return initialLayout();
  const r = raw as Record<string, unknown>;
  const preset = PRESET_IDS.has(r.preset as Preset) ? (r.preset as Preset) : "balanced";
  const pane = (v: unknown) =>
    PANE_STATES.has(v as PaneState) && v !== "overlay" ? (v as PaneState) : undefined;
  return { preset, full: r.full === true, copilot: pane(r.copilot), quote: pane(r.quote) };
}
