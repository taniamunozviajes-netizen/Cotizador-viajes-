import { describe, expect, it } from "vitest";
import { matchShortcut, shortcutKeys, type KeyLike } from "./shortcuts";

const k = (over: Partial<KeyLike>): KeyLike => ({
  key: "",
  code: "",
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});

const win = { mac: false, inInput: false };
const mac = { mac: true, inInput: false };

describe("matchShortcut", () => {
  it("? abre el mapa de atajos, pero no mientras se escribe", () => {
    expect(matchShortcut(k({ key: "?", code: "Minus", shiftKey: true }), win)).toBe("help");
    expect(matchShortcut(k({ key: "?", code: "Minus", shiftKey: true }), { mac: false, inInput: true })).toBeNull();
  });

  it("presets con Alt+número en ambas plataformas", () => {
    expect(matchShortcut(k({ code: "Digit1", key: "1", altKey: true }), win)).toBe("preset.balanced");
    expect(matchShortcut(k({ code: "Digit4", key: "¢", altKey: true }), mac)).toBe("preset.build");
    // Ctrl+1 es del navegador: no lo tomamos
    expect(matchShortcut(k({ code: "Digit1", key: "1", ctrlKey: true }), win)).toBeNull();
  });

  it("Mod según plataforma", () => {
    expect(matchShortcut(k({ code: "KeyK", key: "k", ctrlKey: true }), win)).toBe("copilot.focus");
    expect(matchShortcut(k({ code: "KeyK", key: "k", metaKey: true }), win)).toBeNull();
    expect(matchShortcut(k({ code: "KeyK", key: "k", metaKey: true }), mac)).toBe("copilot.focus");
    expect(matchShortcut(k({ code: "KeyF", key: "F", ctrlKey: true, shiftKey: true }), win)).toBe("workspace.full");
    expect(matchShortcut(k({ code: "KeyF", key: "f", ctrlKey: true }), win)).toBeNull(); // Ctrl F = buscar del navegador
    expect(matchShortcut(k({ code: "Backslash", key: "\\", ctrlKey: true }), win)).toBe("copilot.toggle");
  });

  it("dentro de un campo solo valen Mod+K y Esc", () => {
    const inInput = { mac: false, inInput: true };
    expect(matchShortcut(k({ code: "Digit2", key: "2", altKey: true }), inInput)).toBeNull();
    expect(matchShortcut(k({ code: "KeyK", key: "k", ctrlKey: true }), inInput)).toBe("copilot.focus");
    expect(matchShortcut(k({ key: "Escape", code: "Escape" }), inInput)).toBe("escape");
  });

  it("rótulos por plataforma", () => {
    expect(shortcutKeys("copilot.focus", false)).toBe("Ctrl K");
    expect(shortcutKeys("copilot.focus", true)).toBe("⌘ K");
    expect(shortcutKeys("preset.research", false)).toBe("Alt 2");
  });
});
