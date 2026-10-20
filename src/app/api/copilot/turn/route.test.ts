import { afterEach, describe, expect, it } from "vitest";
import { POST } from "./route";
import { sanitizeThread, threadReducer, EMPTY_THREAD } from "@/lib/copilot/thread";
import { EMPTY_SEARCH_STATE, searchStateReducer } from "@/lib/copilot/state";
import { startAiTurn, type AiTurnRecord } from "@/lib/ai/turnLog";

const post = (body: unknown) =>
  POST(new Request("http://localhost/api/copilot/turn", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), undefined);

describe("POST /api/copilot/turn", () => {
  const prev = process.env.COPILOT_AGENT;
  afterEach(() => {
    if (prev === undefined) delete process.env.COPILOT_AGENT;
    else process.env.COPILOT_AGENT = prev;
  });

  it("apagado por defecto: 404 y la UI sigue con el router viejo", async () => {
    delete process.env.COPILOT_AGENT;
    const res = await post({ message: "hola" });
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("agent_disabled");
  });

  it("con el flag valida el pedido antes de abrir el stream", async () => {
    process.env.COPILOT_AGENT = "1";
    const res = await post({ message: "" });
    expect(res.status).toBe(422);
  });
});

describe("piezas del agente en el hilo y el estado", () => {
  it("las propuestas nuevas (markup, plan sobre el tope) sobreviven al saneo, vencidas", () => {
    let t = threadReducer(EMPTY_THREAD, {
      type: "ADD",
      entry: { id: "p1", at: "2026-10-20T10:00:00Z", type: "proposal", title: "Cambiar el markup", status: "pending", action: { kind: "set_markup", percent: 0, diff: ["Markup: 25% → 0%"] } },
    });
    t = threadReducer(t, {
      type: "ADD",
      entry: {
        id: "p2",
        at: "2026-10-20T10:00:01Z",
        type: "proposal",
        title: "Correr la búsqueda",
        status: "pending",
        action: { kind: "agent_plan", request: "research", calls: [{ tool: "run_research", args: { origins: ["EZE"] }, estimateUsd: 0.08 }], estimateUsd: 0.08, capUsd: 0.05 },
      },
    });
    const back = sanitizeThread(JSON.parse(JSON.stringify(t)))!;
    expect(back.entries.map((e) => e.type === "proposal" && [e.action.kind, e.status])).toEqual([
      ["set_markup", "dismissed"],
      ["agent_plan", "dismissed"],
    ]);
  });

  it("REPLACE toma el estado que devuelve el turno, saneado", () => {
    const s = searchStateReducer(EMPTY_SEARCH_STATE, {
      type: "REPLACE",
      state: { ...EMPTY_SEARCH_STATE, budgetSpentUsd: 0.02, searches: [{ id: "x", tool: "inventada" }] } as never,
    });
    expect(s.budgetSpentUsd).toBe(0.02);
    expect(s.searches).toEqual([]);
  });

  it("el turnLog registra las llamadas del loop y la contabilidad del agente", () => {
    let line = "";
    const turn = startAiTurn("r1", "copilot/turn", { sink: (l) => (line = l), now: () => 0 });
    turn.record({ model: "m", promptTokens: 10, completionTokens: 2, totalTokens: 12, costUsd: 0.001, latencyMs: 5 });
    turn.record(null, new Error("timeout"));
    turn.finish({
      outcome: "ai:answer",
      agent: { budgetUsd: 0.5, providerUsd: 0.002, totalUsd: 0.003, iterations: 2, tools: [{ name: "search_flights", ok: true, costUsd: 0.002, ms: 3 }], guard: "ok", pending: 0, asked: false },
    });
    const rec = JSON.parse(line) as AiTurnRecord;
    expect(rec).toMatchObject({ calls: 2, costUsd: 0.001, error: "timeout", agent: { totalUsd: 0.003, tools: [{ name: "search_flights" }] } });
  });
});
