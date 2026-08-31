import { describe, expect, it } from "vitest";
import { explain } from "./explain";
import { score } from "@/lib/scoring/engine";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { ScoreCandidate } from "@/lib/scoring/types";

const A: ScoreCandidate = { id: "A", priceUsd: 460, durationMinutes: 770, stops: 1, overnight: false, selfTransfer: false, confidence: "confirmed" };
const B: ScoreCandidate = { id: "B", priceUsd: 712, durationMinutes: 589, stops: 0, overnight: false, selfTransfer: false, confidence: "confirmed" };
const C: ScoreCandidate = { id: "C", priceUsd: 1200, durationMinutes: 700, stops: 1, overnight: false, selfTransfer: false, confidence: "confirmed" };
const ranking = score([A, B, C], { weights: DEFAULT_WEIGHTS });

describe("explain", () => {
  it("sin LLM → fallback determinista", async () => {
    const e = await explain(ranking);
    expect(e.source).toBe("fallback");
    expect(e.text).toContain("USD 460");
  });

  it("LLM válido (solo números permitidos) → source ai, usa el texto del LLM", async () => {
    const e = await explain(ranking, async () => "Por USD 252 más tenés una directa: conviene.");
    expect(e.source).toBe("ai");
    expect(e.text).toContain("directa");
  });

  it("LLM con número INVENTADO → cae al fallback (anti-alucinación)", async () => {
    const e = await explain(ranking, async () => "La mejor cuesta USD 350, ganga total.");
    expect(e.source).toBe("fallback");
    expect(e.text).not.toContain("350");
  });

  it("LLM que lanza → fallback", async () => {
    const e = await explain(ranking, async () => {
      throw new Error("timeout");
    });
    expect(e.source).toBe("fallback");
  });

  it("ranking vacío (todo filtrado) → source empty", async () => {
    const empty = score([A, B], { weights: DEFAULT_WEIGHTS, constraints: { budgetUsdMax: 1 } });
    const e = await explain(empty, async () => "cualquier cosa");
    expect(e.source).toBe("empty");
  });
});
