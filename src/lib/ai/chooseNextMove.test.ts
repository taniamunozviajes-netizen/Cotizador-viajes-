import { describe, it, expect } from "vitest";
import { chooseNextLever } from "./chooseNextMove";
import type { NextMoveContext } from "@/lib/quote/researchDirector";

const ctx: NextMoveContext = {
  destinations: ["MAD", "BCN"],
  availableLevers: ["widen-dates", "alt-airports", "relax-filters"],
  history: [{ strategy: "baseline", note: "base", foundConfirmed: 4, improved: true, magnitude: "notable" }],
  budget: { callsLeftFrac: 0.6, timeLeftFrac: 0.7 },
};

describe("chooseNextLever", () => {
  it("sin LLM cae a la primera palanca disponible (determinista)", async () => {
    const d = await chooseNextLever(ctx);
    expect(d.lever).toBe("widen-dates");
    expect(d.source).toBe("fallback");
  });

  it("acepta una palanca válida del LLM", async () => {
    const llm = async () => JSON.stringify({ lever: "alt-airports", rationale: "probar orígenes vecinos" });
    const d = await chooseNextLever(ctx, llm);
    expect(d.lever).toBe("alt-airports");
    expect(d.source).toBe("ai");
    expect(d.rationale).toContain("vecinos");
  });

  it("acepta 'stop'", async () => {
    const llm = async () => JSON.stringify({ lever: "stop", rationale: "presupuesto bajo" });
    const d = await chooseNextLever(ctx, llm);
    expect(d.lever).toBe("stop");
    expect(d.source).toBe("ai");
  });

  it("baranda: palanca inventada / no disponible → fallback determinista", async () => {
    const llm = async () => JSON.stringify({ lever: "teletransporte", rationale: "inventada" });
    const d = await chooseNextLever(ctx, llm);
    expect(d.lever).toBe("widen-dates"); // primera disponible
    expect(d.source).toBe("fallback");
  });

  it("baranda: elegir una palanca YA corrida (no disponible) → fallback", async () => {
    const llm = async () => JSON.stringify({ lever: "baseline" });
    const d = await chooseNextLever(ctx, llm);
    expect(d.source).toBe("fallback");
  });

  it("JSON inválido del LLM → fallback", async () => {
    const llm = async () => "no soy json";
    const d = await chooseNextLever(ctx, llm);
    expect(d.source).toBe("fallback");
  });

  it("sin palancas disponibles → stop", async () => {
    const d = await chooseNextLever({ ...ctx, availableLevers: [] });
    expect(d.lever).toBe("stop");
  });
});
