import { describe, expect, it } from "vitest";
import { sseResponse } from "./sse";
import { throwIfAborted } from "./flights/searchContext";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** Lee eventos SSE ya parseados de una Response. */
async function readEvents(res: Response, max = Infinity) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Array<{ event: string; data: unknown }> = [];
  let buf = "";
  while (events.length < max) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? "";
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "null");
      events.push({ event, data });
    }
  }
  return { events, reader };
}

/**
 * Simula un pipeline de grilla: N búsquedas en serie, cada una "en vuelo" un
 * rato; emite una celda por búsqueda. Cuenta cuántas llegó a disparar.
 */
function fakePipeline(total: number) {
  const state = { started: 0 };
  const run = async (send: (e: string, d: unknown) => void, signal: AbortSignal) => {
    for (let i = 0; i < total; i++) {
      throwIfAborted(signal);
      state.started++;
      await tick(10);
      send("cell", { i });
    }
    send("result", { done: true });
  };
  return { state, run };
}

describe("sseResponse", () => {
  it("emite los eventos en orden y cierra el stream", async () => {
    const { run } = fakePipeline(3);
    const res = sseResponse(undefined, run);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const { events } = await readEvents(res);
    expect(events.map((e) => e.event)).toEqual(["cell", "cell", "cell", "result"]);
  });

  it("abortar el stream (el cliente cancela la lectura) detiene las búsquedas pendientes", async () => {
    const { state, run } = fakePipeline(50);
    const res = sseResponse(undefined, run);
    const { events, reader } = await readEvents(res, 2);
    expect(events).toHaveLength(2);

    await reader.cancel();
    const atCancel = state.started;
    await tick(60);
    // A lo sumo terminó la que estaba en vuelo; no arrancó ninguna más.
    expect(state.started).toBeLessThanOrEqual(atCancel);
    expect(state.started).toBeLessThan(50);
  });

  it("abortar el signal del request (pestaña cerrada) detiene las búsquedas pendientes", async () => {
    const { state, run } = fakePipeline(50);
    const ac = new AbortController();
    const res = sseResponse(ac.signal, run);
    const reading = readEvents(res);
    await tick(25);
    ac.abort();
    const atAbort = state.started;
    const { events } = await reading; // el stream se cierra solo
    await tick(60);
    expect(state.started).toBeLessThanOrEqual(atAbort);
    expect(state.started).toBeLessThan(50);
    expect(events.some((e) => e.event === "result")).toBe(false);
  });

  it("con el request ya abortado el pipeline ve el signal abortado desde el inicio", async () => {
    const ac = new AbortController();
    ac.abort();
    let seen: boolean | undefined;
    const res = sseResponse(ac.signal, async (_send, signal) => {
      seen = signal.aborted;
    });
    await readEvents(res);
    expect(seen).toBe(true);
  });

  it("send después de cancelar no lanza", async () => {
    let late: (() => void) | undefined;
    const res = sseResponse(undefined, async (send, signal) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      late = () => send("cell", { tarde: true });
      late();
    });
    const reader = res.body!.getReader();
    await reader.cancel();
    await tick();
    expect(late).toBeDefined();
    expect(() => late!()).not.toThrow();
  });

  it("si run lanza, el stream igual se cierra", async () => {
    const res = sseResponse(undefined, async (send) => {
      send("step", 1);
      throw new Error("boom");
    });
    const { events } = await readEvents(res);
    expect(events).toEqual([{ event: "step", data: 1 }]);
  });
});
