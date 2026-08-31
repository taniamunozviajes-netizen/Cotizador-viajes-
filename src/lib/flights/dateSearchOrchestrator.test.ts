import { afterEach, describe, expect, it } from "vitest";
import { tryDateSource } from "./dateSearchOrchestrator";
import { FAILURE_THRESHOLD, providerMetric, recordProviderCall, resetMetrics } from "./metrics";

afterEach(() => resetMetrics());

describe("tryDateSource", () => {
  it("devuelve el dato y registra 'ok' cuando trae datos", async () => {
    const v = await tryDateSource({
      id: "gflights",
      run: async () => ({ n: 3 }),
      hasData: (x) => x.n > 0,
    });
    expect(v).toEqual({ n: 3 });
    expect(providerMetric("gflights").lastStatus).toBe("ok");
  });

  it("devuelve null y registra 'empty' cuando no hay datos", async () => {
    const v = await tryDateSource({
      id: "itamx",
      run: async () => ({ n: 0 }),
      hasData: (x) => x.n > 0,
    });
    expect(v).toBeNull();
    expect(providerMetric("itamx").lastStatus).toBe("empty");
  });

  it("devuelve null y registra 'error' cuando la fuente lanza (no propaga)", async () => {
    const v = await tryDateSource({
      id: "liteapi",
      run: async () => {
        throw new Error("boom 403");
      },
      hasData: () => true,
    });
    expect(v).toBeNull();
    const m = providerMetric("liteapi");
    expect(m.lastStatus).toBe("error");
    expect(m.lastError).toContain("boom");
  });

  it("saltea (skipped) y no llama si el circuito está abierto", async () => {
    // Abrir el circuito con fallos consecutivos.
    for (let i = 0; i < FAILURE_THRESHOLD; i++) recordProviderCall("ignav", "error", 10);
    let called = false;
    const v = await tryDateSource({
      id: "ignav",
      run: async () => {
        called = true;
        return { n: 1 };
      },
      hasData: () => true,
    });
    expect(v).toBeNull();
    expect(called).toBe(false);
    expect(providerMetric("ignav").lastStatus).toBe("skipped");
  });

  it("registra 'timeout' si la fuente se pasa del backstop", async () => {
    const v = await tryDateSource({
      id: "gflights",
      timeoutMs: 20,
      run: () => new Promise((r) => setTimeout(() => r({ n: 1 }), 100)),
      hasData: () => true,
    });
    expect(v).toBeNull();
    expect(providerMetric("gflights").lastStatus).toBe("timeout");
  });
});
