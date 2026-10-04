import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { getSettings, saveSettings } from "./settings";
import { dataPath } from "./dataDir";

// Mismo archivo que usa settings.ts: en tests vive en el DATA_DIR temporal.
const FILE = dataPath(".runtime-settings.json");

function cleanup() {
  try {
    fs.unlinkSync(FILE);
  } catch {}
}

describe("settings store", () => {
  beforeEach(cleanup);
  afterEach(cleanup);

  it("sin archivo devuelve {}", () => {
    expect(getSettings()).toEqual({});
  });

  it("guarda y relee un patch (whitelisted)", () => {
    saveSettings({ flightMarkupPercent: 20, defaultMarket: "AR" });
    const s = getSettings();
    expect(s.flightMarkupPercent).toBe(20);
    expect(s.defaultMarket).toBe("AR");
  });

  it("mergea patches sucesivos y borra campos con valor vacío", () => {
    saveSettings({ flightMarkupPercent: 20, itamxSalesCity: "NYC" });
    saveSettings({ defaultMarket: "US" }); // no toca los anteriores
    let s = getSettings();
    expect(s.flightMarkupPercent).toBe(20);
    expect(s.itamxSalesCity).toBe("NYC");
    expect(s.defaultMarket).toBe("US");

    saveSettings({ itamxSalesCity: "" }); // "" borra el override
    s = getSettings();
    expect(s.itamxSalesCity).toBeUndefined();
    expect(s.flightMarkupPercent).toBe(20);
  });

  it("ignora claves no whitelisteadas", () => {
    saveSettings({ hacker: "x", flightMarkupPercent: 10 } as never);
    const s = getSettings() as Record<string, unknown>;
    expect(s.hacker).toBeUndefined();
    expect(s.flightMarkupPercent).toBe(10);
  });
});
