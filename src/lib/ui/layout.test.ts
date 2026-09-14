import { describe, expect, it } from "vitest";
import {
  dragBounds,
  rubberband,
  initialLayout,
  layoutFor,
  layoutReducer,
  MAX_COPILOT,
  MIN_WORKSPACE,
  parseLayout,
  snapPane,
  type Preset,
} from "./layout";

const PRESETS: Preset[] = ["balanced", "research", "converse", "build"];

describe("layoutFor", () => {
  it("presets a 1440", () => {
    const at = (preset: Preset) => layoutFor({ preset, full: false }, 1440);
    expect(at("balanced")).toMatchObject({ copilot: { state: "normal", width: 320 }, quote: { state: "normal", width: 320 }, workspaceMode: "normal" });
    expect(at("research")).toMatchObject({ copilot: { state: "rail", width: 56 }, quote: { state: "compact", width: 280 } });
    expect(at("converse")).toMatchObject({ copilot: { state: "wide", width: 440 }, quote: { state: "rail", width: 64 } });
    expect(at("build")).toMatchObject({ copilot: { state: "rail" }, quote: { state: "editor", width: 560 }, workspaceMode: "preview" });
  });

  it("1280–1439 usa anchos ajustados", () => {
    expect(layoutFor(initialLayout(), 1300)).toMatchObject({ copilot: { width: 300 }, quote: { width: 300 } });
  });

  it("por debajo de 1280 el copiloto arranca cerrado y, abierto a mano, flota", () => {
    expect(layoutFor(initialLayout(), 1200).copilot.state).toBe("rail");
    let s = layoutReducer(initialLayout(), { type: "TOGGLE_PANE", pane: "copilot", current: "rail" });
    const l = layoutFor(s, 1200);
    expect(l.copilot.state).toBe("overlay");
    expect(l.copilot.width).toBe(56);
    expect(l.copilot.overlayWidth).toBe(360);
    s = layoutReducer(s, { type: "TOGGLE_PANE", pane: "copilot", current: l.copilot.state });
    expect(layoutFor(s, 1200).copilot.state).toBe("rail");
  });

  it("pantalla completa: laterales a riel", () => {
    const l = layoutFor({ preset: "build", full: true }, 1440);
    expect(l).toMatchObject({ copilot: { state: "rail" }, quote: { state: "rail" }, workspaceMode: "full" });
  });

  it("invariantes en todos los presets y anchos de 900 a 2560", () => {
    for (const preset of PRESETS) {
      for (const full of [false, true]) {
        for (let vw = 900; vw <= 2560; vw += 20) {
          const l = layoutFor({ preset, full }, vw);
          expect(l.workspaceWidth, `${preset} full=${full} @${vw}`).toBeGreaterThanOrEqual(MIN_WORKSPACE);
          expect(l.copilot.width).toBeLessThanOrEqual(MAX_COPILOT);
          expect(l.quote.width).toBeGreaterThan(0); // la cotización nunca desaparece
        }
      }
    }
  });

  it("overrides manuales con degradación: editor + wide a 1440 no aplasta el workspace", () => {
    const l = layoutFor({ preset: "balanced", full: false, copilot: "wide", quote: "editor" }, 1440);
    expect(l.workspaceWidth).toBeGreaterThanOrEqual(MIN_WORKSPACE);
    expect(l.quote.state).toBe("normal");
  });

  it("editor abierto a mano en Equilibrado: el copiloto cede a riel y el editor entra", () => {
    const l = layoutFor({ preset: "balanced", full: false, quote: "editor" }, 1440);
    expect(l.quote.state).toBe("editor");
    expect(l.copilot.state).toBe("rail");
    expect(l.workspaceWidth).toBeGreaterThanOrEqual(MIN_WORKSPACE);
    // Si no entra ni así, el editor también degrada.
    const small = layoutFor({ preset: "balanced", full: false, quote: "editor" }, 1100);
    expect(small.workspaceWidth).toBeGreaterThanOrEqual(MIN_WORKSPACE - 1);
  });
});

describe("layoutReducer", () => {
  it("SET_PRESET limpia overrides y full", () => {
    let s = layoutReducer(initialLayout(), { type: "SET_PANE", pane: "quote", state: "rail" });
    s = layoutReducer(s, { type: "TOGGLE_FULL" });
    s = layoutReducer(s, { type: "SET_PRESET", preset: "research" });
    expect(s).toEqual({ preset: "research", full: false });
  });

  it("TOGGLE_PANE alterna riel ↔ abierto", () => {
    let s = layoutReducer({ preset: "research", full: false }, { type: "TOGGLE_PANE", pane: "copilot" });
    expect(layoutFor(s, 1440).copilot.state).toBe("normal");
    s = layoutReducer(s, { type: "TOGGLE_PANE", pane: "copilot" });
    expect(layoutFor(s, 1440).copilot.state).toBe("rail");
  });

  it("DRAG_END proyecta el momentum", () => {
    // soltado cerca del riel pero lanzado hacia afuera → abre
    expect(snapPane("copilot", 120, 1500)).toBe("normal");
    expect(snapPane("copilot", 120, 3000)).toBe("wide");
    // soltado a 300 sin velocidad → normal
    expect(snapPane("copilot", 300, 0)).toBe("normal");
    // soltado a 300 lanzado hacia adentro → riel
    expect(snapPane("copilot", 300, -4000)).toBe("rail");
    expect(snapPane("quote", 540, 0)).toBe("editor");
    const s = layoutReducer(initialLayout(), { type: "DRAG_END", pane: "quote", width: 90, velocity: -500 });
    expect(s.quote).toBe("rail");
  });
});

describe("parseLayout", () => {
  it("valida lo persistido", () => {
    expect(parseLayout(null)).toEqual(initialLayout());
    expect(parseLayout({ preset: "xx", full: "yes", copilot: "overlay", quote: "editor" })).toEqual({
      preset: "balanced",
      full: false,
      copilot: undefined,
      quote: "editor",
    });
  });
});

describe("arrastre", () => {
  it("límites: del riel al estado más ancho, copiloto con tope", () => {
    expect(dragBounds("quote")).toEqual({ min: 64, max: 560 });
    expect(dragBounds("copilot").max).toBeLessThanOrEqual(MAX_COPILOT);
  });

  it("rubberband: igual adentro, resiste afuera y nunca pasa de 120px extra", () => {
    expect(rubberband(300, 64, 560)).toBe(300);
    const a = rubberband(600, 64, 560);
    const b = rubberband(900, 64, 560);
    expect(a).toBeGreaterThan(560);
    expect(a - 560).toBeLessThan(40);
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(680);
    expect(rubberband(0, 64, 560)).toBeLessThan(64);
  });
});
