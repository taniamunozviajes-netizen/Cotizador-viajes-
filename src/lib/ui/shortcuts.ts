/**
 * Registro PURO de atajos de teclado del workspace.
 *
 * Los presets van con Alt+1..4 y no con Ctrl+1..4: en Chrome/Edge Ctrl+número
 * cambia de pestaña del navegador y la página no lo puede interceptar.
 * "Mod" = Ctrl en Windows/Linux, ⌘ en Mac.
 */

export type ShortcutAction =
  | "preset.balanced"
  | "preset.research"
  | "preset.converse"
  | "preset.build"
  | "workspace.full"
  | "copilot.focus"
  | "copilot.toggle"
  | "client.toggle"
  | "help"
  | "escape";

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface ShortcutDef {
  action: ShortcutAction;
  label: string;
  /** Rótulo del atajo para Windows y Mac. */
  keys: { win: string; mac: string };
  /** Se permite aunque el foco esté en un campo de texto. */
  inInputs: boolean;
  match: (e: KeyLike, mac: boolean) => boolean;
}

const mod = (e: KeyLike, mac: boolean) => (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
const noMod = (e: KeyLike) => !e.ctrlKey && !e.metaKey;

function altDigit(n: number) {
  return (e: KeyLike) => e.altKey && noMod(e) && !e.shiftKey && e.code === `Digit${n}`;
}

export const SHORTCUTS: ShortcutDef[] = [
  { action: "preset.balanced", label: "Equilibrado", keys: { win: "Alt 1", mac: "⌥ 1" }, inInputs: false, match: altDigit(1) },
  { action: "preset.research", label: "Investigar", keys: { win: "Alt 2", mac: "⌥ 2" }, inInputs: false, match: altDigit(2) },
  { action: "preset.converse", label: "Conversar", keys: { win: "Alt 3", mac: "⌥ 3" }, inInputs: false, match: altDigit(3) },
  { action: "preset.build", label: "Armar", keys: { win: "Alt 4", mac: "⌥ 4" }, inInputs: false, match: altDigit(4) },
  {
    action: "workspace.full",
    label: "Workspace a pantalla completa",
    keys: { win: "Ctrl Shift F", mac: "⌘ ⇧ F" },
    inInputs: false,
    match: (e, mac) => mod(e, mac) && e.shiftKey && !e.altKey && e.code === "KeyF",
  },
  {
    action: "copilot.focus",
    label: "Hablarle al copiloto",
    keys: { win: "Ctrl K", mac: "⌘ K" },
    inInputs: true,
    match: (e, mac) => mod(e, mac) && !e.shiftKey && !e.altKey && e.code === "KeyK",
  },
  {
    action: "copilot.toggle",
    label: "Abrir / cerrar copiloto",
    keys: { win: "Ctrl \\", mac: "⌘ \\" },
    inInputs: false,
    match: (e, mac) => mod(e, mac) && !e.shiftKey && !e.altKey && e.code === "Backslash",
  },
  {
    action: "client.toggle",
    label: "Modo cliente (oculta margen)",
    keys: { win: "Ctrl Shift M", mac: "⌘ ⇧ M" },
    inInputs: false,
    match: (e, mac) => mod(e, mac) && e.shiftKey && !e.altKey && e.code === "KeyM",
  },
  {
    action: "help",
    label: "Ver los atajos",
    keys: { win: "?", mac: "?" },
    inInputs: false,
    match: (e) => e.key === "?" && noMod(e) && !e.altKey,
  },
  { action: "escape", label: "Cerrar", keys: { win: "Esc", mac: "Esc" }, inInputs: true, match: (e) => e.key === "Escape" && noMod(e) },
];

/**
 * Acción que corresponde a un evento de teclado, o null. `inInput` = el foco está
 * en un campo editable (ahí solo valen los atajos marcados `inInputs`).
 */
export function matchShortcut(e: KeyLike, opts: { mac: boolean; inInput: boolean }): ShortcutAction | null {
  for (const s of SHORTCUTS) {
    if (opts.inInput && !s.inInputs) continue;
    if (s.match(e, opts.mac)) return s.action;
  }
  return null;
}

export function shortcutKeys(action: ShortcutAction, mac: boolean): string {
  const def = SHORTCUTS.find((s) => s.action === action);
  return def ? (mac ? def.keys.mac : def.keys.win) : "";
}
