import { describe, it, expect } from "vitest";
import { createPool, pooledMap } from "./concurrency";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isAbortError(err: unknown): boolean {
  return Boolean(err) && (err as { name?: string }).name === "AbortError";
}

describe("createPool — validación", () => {
  it("rechaza concurrency inválido", () => {
    for (const bad of [0, -1, 1.5, NaN, Number.NEGATIVE_INFINITY]) {
      expect(() => createPool(bad)).toThrow(TypeError);
    }
  });

  it("acepta enteros >= 1 e Infinity", () => {
    expect(() => createPool(1)).not.toThrow();
    expect(() => createPool(8)).not.toThrow();
    expect(() => createPool(Number.POSITIVE_INFINITY)).not.toThrow();
  });
});

describe("createPool — límite de concurrencia", () => {
  it("no supera el límite y completa todas las tareas con su valor", async () => {
    const pool = createPool(2);
    let running = 0;
    let maxRunning = 0;

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        pool(async () => {
          running++;
          maxRunning = Math.max(maxRunning, running);
          await sleep(15);
          running--;
          return i * 2;
        }),
      ),
    );

    expect(results).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(maxRunning).toBe(2);
    expect(pool.activeCount).toBe(0);
    expect(pool.pendingCount).toBe(0);
  });

  it("arranca en orden FIFO y serializa con concurrency 1", async () => {
    const pool = createPool(1);
    const started: number[] = [];
    const order: string[] = [];

    const a = pool(async () => {
      await sleep(20);
      order.push("a");
      return "a";
    });
    const rest = Array.from({ length: 4 }, (_, i) =>
      pool(async () => {
        started.push(i);
        return i;
      }),
    );

    await sleep(0); // el pool arranca las tareas en el próximo microtask
    expect(pool.activeCount).toBe(1);
    expect(pool.pendingCount).toBe(4);

    await Promise.all([a, ...rest]);
    expect(order).toEqual(["a"]); // la primera terminó antes de que arranque ninguna
    expect(started).toEqual([0, 1, 2, 3]);
  });

  it("con Infinity corre todo en paralelo", async () => {
    const pool = createPool(Number.POSITIVE_INFINITY);
    let running = 0;
    let maxRunning = 0;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        pool(async () => {
          running++;
          maxRunning = Math.max(maxRunning, running);
          await sleep(10);
          running--;
        }),
      ),
    );
    expect(maxRunning).toBe(10);
  });
});

describe("createPool — errores", () => {
  it("propaga el error de la tarea sin romper el pool", async () => {
    const pool = createPool(1);
    const boom = pool(async () => {
      throw new Error("boom");
    });
    await expect(boom).rejects.toThrow("boom");
    // el slot se liberó: la siguiente tarea corre normal
    expect(await pool(async () => "ok")).toBe("ok");
    expect(pool.activeCount).toBe(0);
  });

  it("convierte un throw síncrono de fn en rechazo", async () => {
    const pool = createPool(1);
    const p = pool(() => {
      throw new Error("sync boom");
    });
    await expect(p).rejects.toThrow("sync boom");
    expect(await pool(async () => "ok")).toBe("ok");
  });
});

describe("createPool — AbortSignal", () => {
  it("rechaza sin ejecutar fn si el signal ya estaba abortado", async () => {
    const pool = createPool(2);
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const p = pool(
      async () => {
        calls++;
        return 1;
      },
      { signal: controller.signal },
    );
    await expect(p).rejects.toSatisfy(isAbortError);
    expect(calls).toBe(0);
    expect(pool.activeCount).toBe(0);
    expect(pool.pendingCount).toBe(0);
  });

  it("aborta una tarea en cola sin ejecutarla (y sin ocupar slot)", async () => {
    const pool = createPool(1);
    const controller = new AbortController();

    let secondCalls = 0;
    const first = pool(async () => {
      await sleep(40);
      return "first";
    });
    const second = pool(
      async () => {
        secondCalls++;
        return "second";
      },
      { signal: controller.signal },
    );
    const third = pool(async () => "third");

    await sleep(0); // la primera arranca; la segunda y la tercera quedan en cola
    expect(pool.pendingCount).toBe(2);
    controller.abort(); // la segunda sigue en cola: no debe ejecutarse nunca
    await expect(second).rejects.toSatisfy(isAbortError);
    expect(secondCalls).toBe(0);
    expect(pool.pendingCount).toBe(1); // la tercera no se ve afectada

    expect(await first).toBe("first");
    expect(await third).toBe("third");
    expect(pool.activeCount).toBe(0);
  });

  it("aborta la espera de una tarea en curso; el slot se libera al terminar", async () => {
    const pool = createPool(1);
    const controller = new AbortController();

    let taskSettled = false;
    const running = pool(
      (signal) =>
        new Promise<string>((_, reject) => {
          signal?.addEventListener("abort", () => {
            // la tarea subyacente tarda en morir: el pool igual corta la espera
            setTimeout(() => reject(new Error("cancelada internamente")), 20);
          });
        }).finally(() => {
          taskSettled = true;
        }),
      { signal: controller.signal },
    );
    const queued = pool(async () => "queued");

    await sleep(10); // la primera ya está corriendo
    controller.abort();

    await expect(running).rejects.toSatisfy(isAbortError); // el caller corta ya
    expect(taskSettled).toBe(false); // la tarea subyacente sigue
    expect(pool.activeCount).toBe(1); // y sigue ocupando su slot

    expect(await queued).toBe("queued"); // arranca recién cuando se libera el slot
    expect(taskSettled).toBe(true);
    expect(pool.activeCount).toBe(0);
  });

  it("un signal compartido cancela todo el fan-out (corriendo y en cola)", async () => {
    const pool = createPool(2);
    const controller = new AbortController();
    // Tareas no cooperativas (ignoran el signal): el pool igual garantiza
    // que el caller deje de esperar apenas se aborta.
    const promises = Array.from({ length: 6 }, (_, i) =>
      pool(
        async () => {
          await sleep(80);
          return i;
        },
        { signal: controller.signal },
      ),
    );

    await sleep(10); // 2 corriendo, 4 en cola
    expect(pool.activeCount).toBe(2);
    expect(pool.pendingCount).toBe(4);

    controller.abort();
    const outcomes = await Promise.allSettled(promises);
    expect(outcomes.every((o) => o.status === "rejected" && isAbortError(o.reason))).toBe(true);
    expect(pool.activeCount).toBe(2); // las que corrían siguen hasta terminar

    await sleep(90); // espera a que mueran las 2 tareas de 80ms
    expect(pool.activeCount).toBe(0);
    expect(pool.pendingCount).toBe(0);
  });

  it("propaga un signal.reason custom como motivo del rechazo", async () => {
    const pool = createPool(1);
    const controller = new AbortController();
    const reason = new Error("cliente desconectado");
    const p = pool(
      async () => {
        await sleep(30);
        return "x";
      },
      { signal: controller.signal },
    );
    controller.abort(reason);
    await expect(p).rejects.toBe(reason);
  });

  it("pasa el signal a fn para que cancele el trabajo real", async () => {
    const pool = createPool(1);
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    await pool(
      (signal) => {
        received = signal;
        return "ok";
      },
      { signal: controller.signal },
    );
    expect(received).toBe(controller.signal);
  });

  it("fn recibe undefined si no se pasó signal", async () => {
    const pool = createPool(1);
    let received: unknown = "sentinel";
    await pool((signal) => {
      received = signal;
      return 1;
    });
    expect(received).toBeUndefined();
  });
});

describe("createPool — clear", () => {
  it("rechaza las tareas en cola y no afecta a las que corren", async () => {
    const pool = createPool(1);
    const running = pool(async () => {
      await sleep(30);
      return "running";
    });
    await sleep(0); // la primera arranca antes del clear
    const p1 = pool(async () => 1);
    const p2 = pool(async () => 2);

    pool.clear();

    await expect(p1).rejects.toSatisfy(isAbortError);
    await expect(p2).rejects.toSatisfy(isAbortError);
    expect(await running).toBe("running");
    expect(pool.pendingCount).toBe(0);
    expect(pool.activeCount).toBe(0);
  });

  it("el pool sigue usable después de clear", async () => {
    const pool = createPool(1);
    const blocker = pool(async () => {
      await sleep(30);
      return "blocker";
    });
    await sleep(0); // el blocker arranca; la que sigue queda en cola
    const dropped = pool(async () => "x");
    pool.clear();
    await expect(dropped).rejects.toSatisfy(isAbortError);
    expect(await blocker).toBe("blocker");
    expect(await pool(async () => "y")).toBe("y");
  });
});

describe("pooledMap", () => {
  it("mapea con límite de concurrencia y preserva el orden de resultados", async () => {
    let running = 0;
    let maxRunning = 0;
    const results = await pooledMap(
      [1, 2, 3, 4, 5, 6],
      async (n) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await sleep(10);
        running--;
        return n * 10;
      },
      2,
    );
    expect(results).toEqual([10, 20, 30, 40, 50, 60]);
    expect(maxRunning).toBe(2);
  });

  it("cancela todo el mapeo con el signal compartido", async () => {
    const controller = new AbortController();
    const p = pooledMap(
      [1, 2, 3],
      async () => {
        await sleep(50);
        return 1;
      },
      1,
      { signal: controller.signal },
    );
    controller.abort();
    await expect(p).rejects.toSatisfy(isAbortError);
  });
});
