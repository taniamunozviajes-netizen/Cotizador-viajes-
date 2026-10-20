import { describe, expect, it } from "vitest";
import { runAiTurn, startAiTurn, type AiTurnRecord } from "./turnLog";
import { usageFromResponse, type LlmCallResult } from "./openrouter";

function fakeCall(results: (LlmCallResult | Error)[]) {
  let i = 0;
  return async () => {
    const r = results[i++];
    if (r instanceof Error) throw r;
    return r;
  };
}

const usage = (model: string, p: number, c: number, cost: number | null, ms: number) => ({
  model,
  promptTokens: p,
  completionTokens: c,
  totalTokens: p + c,
  costUsd: cost,
  latencyMs: ms,
});

describe("usageFromResponse", () => {
  it("lee tokens, modelo y costo de OpenRouter", () => {
    const u = usageFromResponse(
      { model: "moonshotai/kimi-k2", usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.00031 } },
      "x",
      850,
    );
    expect(u).toEqual({ model: "moonshotai/kimi-k2", promptTokens: 100, completionTokens: 20, totalTokens: 120, costUsd: 0.00031, latencyMs: 850 });
  });

  it("sin usage: ceros, costo null y el modelo configurado", () => {
    expect(usageFromResponse({}, "cfg-model", 10)).toEqual({
      model: "cfg-model",
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: null,
      latencyMs: 10,
    });
  });
});

describe("startAiTurn", () => {
  it("suma el consumo de CADA llamada del turno y escribe una línea JSONL", async () => {
    const lines: string[] = [];
    let t = 1000;
    const turn = startAiTurn("req-1", "ai/grid-chat", {
      sink: (l) => lines.push(l),
      now: () => t,
      call: fakeCall([
        { text: "a", usage: usage("m1", 100, 10, 0.001, 400) },
        { text: "b", usage: usage("m1", 50, 5, 0.0005, 300) },
      ]),
    });
    const llm = turn.llm();
    expect(await llm("s", "u")).toBe("a");
    expect(await llm("s", "u")).toBe("b");
    t = 1900;
    const rec = turn.finish({ outcome: "ai" });
    expect(rec).toMatchObject({
      requestId: "req-1",
      route: "ai/grid-chat",
      model: "m1",
      calls: 2,
      promptTokens: 150,
      completionTokens: 15,
      costUsd: 0.0015,
      latencyMs: 900,
      llmMs: 700,
      outcome: "ai",
      error: null,
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]) as AiTurnRecord).toEqual(rec);
    // Idempotente: cerrar dos veces no duplica la línea.
    turn.finish();
    expect(lines).toHaveLength(1);
  });

  it("registra el error de una llamada fallida (el endpoint cae a su fallback)", async () => {
    const lines: string[] = [];
    const turn = startAiTurn("req-2", "ai/explain", { sink: (l) => lines.push(l), call: fakeCall([new Error("OpenRouter respondió 502")]) });
    await expect(turn.llm()("s", "u")).rejects.toThrow("502");
    const rec = turn.finish({ outcome: "fallback" });
    expect(rec).toMatchObject({ calls: 1, model: null, costUsd: null, outcome: "fallback", error: "OpenRouter respondió 502" });
  });

  it("dos turnos concurrentes no se mezclan (el usage no es global)", async () => {
    const a: string[] = [];
    const b: string[] = [];
    const ta = startAiTurn("A", "ai/explain", { sink: (l) => a.push(l), call: fakeCall([{ text: "x", usage: usage("ma", 10, 1, 0.1, 1) }]) });
    const tb = startAiTurn("B", "ai/explain", { sink: (l) => b.push(l), call: fakeCall([{ text: "y", usage: usage("mb", 20, 2, 0.2, 1) }]) });
    await Promise.all([ta.llm()("s", "u"), tb.llm()("s", "u")]);
    expect(ta.finish().promptTokens).toBe(10);
    expect(tb.finish().promptTokens).toBe(20);
  });

  it("pasa el signal del request a cada llamada", async () => {
    const ctrl = new AbortController();
    let seen: AbortSignal | undefined;
    const turn = startAiTurn("r", "ai/explain", {
      sink: () => {},
      signal: ctrl.signal,
      call: async (_s, _u, opts) => {
        seen = opts?.signal;
        return { text: "ok", usage: usage("m", 1, 1, null, 1) };
      },
    });
    await turn.llm()("s", "u");
    expect(seen).toBe(ctrl.signal);
  });
});

describe("runAiTurn", () => {
  it("toma `source` del resultado como outcome", async () => {
    const lines: string[] = [];
    const r = await runAiTurn({ requestId: "r", route: "ai/explain" }, async () => ({ text: "hola", source: "fallback" }), {
      sink: (l) => lines.push(l),
    });
    expect(r.source).toBe("fallback");
    expect(JSON.parse(lines[0]).outcome).toBe("fallback");
  });

  it("si el turno revienta, igual deja la línea con el error", async () => {
    const lines: string[] = [];
    await expect(
      runAiTurn({ requestId: "r", route: "ai/explain" }, async () => {
        throw new Error("boom");
      }, { sink: (l) => lines.push(l) }),
    ).rejects.toThrow("boom");
    expect(JSON.parse(lines[0]).error).toBe("boom");
  });
});
