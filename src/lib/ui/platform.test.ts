import { describe, expect, it } from "vitest";
import { isMacPlatform, modKey, shortcutLabel } from "./platform";

describe("platform", () => {
  it("detecta Mac y no-Mac", () => {
    expect(isMacPlatform("MacIntel")).toBe(true);
    expect(isMacPlatform("macOS")).toBe(true);
    expect(isMacPlatform("Win32")).toBe(false);
    expect(isMacPlatform("Windows")).toBe(false);
    expect(isMacPlatform("")).toBe(false);
  });

  it("modKey según plataforma", () => {
    expect(modKey(true)).toBe("⌘");
    expect(modKey(false)).toBe("Ctrl");
  });

  it("isMac en node (sin navigator) usa Ctrl", () => {
    expect(modKey()).toBe(typeof navigator === "undefined" ? "Ctrl" : modKey());
  });

  it("shortcutLabel", () => {
    expect(shortcutLabel("K", { mac: false })).toBe("Ctrl K");
    expect(shortcutLabel("K", { mac: true })).toBe("⌘ K");
    expect(shortcutLabel("M", { mac: false, shift: true })).toBe("Ctrl Shift M");
    expect(shortcutLabel("M", { mac: true, shift: true })).toBe("⌘ ⇧ M");
  });
});
