import { describe, expect, it } from "vitest";
import { rankLadder, type LadderMoveInfo, type RankGoal } from "./rankLadder";

const moves: LadderMoveInfo[] = [
  { index: 0, lever: "baseline", destination: "MAD", note: "Baseline MAD" },
  { index: 1, lever: "baseline", destination: "BCN", note: "Baseline BCN" },
  { index: 2, lever: "widen-dates", destination: "MAD", note: "Ampliar MAD" },
  { index: 3, lever: "pos-sweep", destination: "MAD", note: "POS MAD" },
];
const goal: RankGoal = { origins: ["COR"], destinations: ["MAD", "BCN"] };

describe("rankLadder — fallback determinista", () => {
  it("sin LLM → orden identidad completo", async () => {
    const r = await rankLadder(moves, goal);
    expect(r.source).toBe("fallback");
    expect(r.order).toEqual([0, 1, 2, 3]);
  });
  it("lista vacía → order vacío, fallback", async () => {
    const r = await rankLadder([], goal, async () => "{}");
    expect(r.order).toEqual([]);
  });
});

describe("rankLadder — IA reordena/poda", () => {
  it("aplica el orden/poda válido de la IA", async () => {
    const llm = async () => JSON.stringify({ order: [0, 1, 2], rationale: "Baseline primero, ampliar MAD; salteo POS." });
    const r = await rankLadder(moves, goal, llm);
    expect(r.source).toBe("ai");
    expect(r.order).toEqual([0, 1, 2]); // podó el 3 (pos-sweep)
    expect(r.rationale).toContain("POS");
  });

  it("descarta índices inexistentes o repetidos", async () => {
    const llm = async () => JSON.stringify({ order: [0, 0, 9, 1, -1, 2] });
    const r = await rankLadder(moves, goal, llm);
    expect(r.order).toEqual([0, 1, 2]); // dedup + saca 9 y -1
  });

  it("order inválido/vacío → cae al orden determinista", async () => {
    const llm = async () => JSON.stringify({ order: [99, 100] });
    const r = await rankLadder(moves, goal, llm);
    expect(r.source).toBe("fallback");
    expect(r.order).toEqual([0, 1, 2, 3]);
  });

  it("LLM que tira → fallback determinista", async () => {
    const llm = async () => { throw new Error("timeout"); };
    const r = await rankLadder(moves, goal, llm);
    expect(r.source).toBe("fallback");
    expect(r.order).toEqual([0, 1, 2, 3]);
  });

  it("extrae JSON envuelto en markdown", async () => {
    const llm = async () => '```json\n{"order":[1,0],"rationale":"BCN primero"}\n```';
    const r = await rankLadder(moves, goal, llm);
    expect(r.order).toEqual([1, 0]);
    expect(r.source).toBe("ai");
  });
});
