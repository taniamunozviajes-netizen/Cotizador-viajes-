/**
 * Pool de concurrencia puro en TypeScript (estilo p-limit, sin dependencias).
 *
 * Objetivo: capear la cantidad de tareas simultáneas cuando se hace fan-out de
 * búsquedas (matriz ida×vuelta, discovery de fechas). Sin esto, una grilla 7x7
 * dispara 49 requests en paralelo y termina en rate limit o timeout.
 *
 * Las tareas encoladas arrancan en el siguiente microtask (como p-limit), en
 * orden FIFO, respetando el límite de concurrencia.
 *
 * Semántica del AbortSignal (opcional, por tarea):
 *  - Abortado ANTES de arrancar (al llamar o mientras espera en cola): la
 *    promesa se rechaza con `signal.reason`, `fn` NUNCA se ejecuta y no ocupa
 *    slot. Ideal para cancelar un fan-out completo cuando el cliente se
 *    desconecta.
 *  - Abortado MIENTRAS corre: la promesa se rechaza de inmediato con
 *    `signal.reason`, pero la tarea subyacente sigue (el pool no puede matar
 *    trabajo que no observa la señal); el slot se libera recién cuando esa
 *    tarea termine. Por eso `fn` recibe el signal como argumento: pasalo al
 *    fetch() o similar para cancelar el trabajo real.
 *
 * OJO: no llames al mismo pool desde adentro de una tarea suya (deadlock).
 */

export interface PoolRunOptions {
  /** Signal opcional para cancelar esta tarea. */
  signal?: AbortSignal;
}

/**
 * Tarea que ejecuta el pool. Recibe el signal de la tarea (si se pasó uno)
 * para poder cancelar el trabajo real (fetch, etc.).
 */
export type PoolTask<T> = (signal?: AbortSignal) => T | PromiseLike<T>;

/** La función wrap/limit que retorna createPool. */
export type PoolExecutor = <T>(fn: PoolTask<T>, options?: PoolRunOptions) => Promise<T>;

export interface Pool extends PoolExecutor {
  /** Cantidad de tareas corriendo ahora. */
  readonly activeCount: number;
  /** Cantidad de tareas esperando un slot. */
  readonly pendingCount: number;
  /**
   * Descarta las tareas EN COLA rechazándolas con un AbortError. No afecta a
   * las que ya están corriendo. A diferencia de p-limit, no deja promesas
   * colgadas: todas las pendientes se rechazan.
   */
  clear(): void;
}

interface Job {
  start(): void;
  abort(reason: unknown): void;
}

/** Error estándar de cancelación (mismo formato que fetch/AbortController). */
function abortLikeError(message: string): Error {
  if (typeof DOMException === "function") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/** `signal.reason` si existe (Node 18+), o un AbortError por compatibilidad. */
function abortReason(signal: AbortSignal): unknown {
  const reason: unknown = (signal as { reason?: unknown }).reason;
  return reason !== undefined ? reason : abortLikeError("La operación fue cancelada");
}

/**
 * Crea un pool con `concurrency` slots. Lanza TypeError si `concurrency` no es
 * un entero >= 1 (se acepta Infinity para "sin límite").
 */
export function createPool(concurrency: number): Pool {
  const valid =
    (Number.isInteger(concurrency) || concurrency === Number.POSITIVE_INFINITY) &&
    concurrency > 0;
  if (!valid) {
    throw new TypeError(
      `createPool: concurrency debe ser un entero >= 1 (recibido: ${concurrency})`,
    );
  }

  const queue: Job[] = [];
  // Un solo listener por signal (compartido por todas las tareas que lo usan)
  // para no disparar el warning de MaxListeners en fan-outs grandes.
  const tracked = new Map<AbortSignal, { listener: () => void; jobs: Set<Job> }>();
  let activeCount = 0;

  const pump = () => {
    while (activeCount < concurrency && queue.length > 0) {
      queue.shift()!.start();
    }
  };

  const track = (signal: AbortSignal, job: Job) => {
    const existing = tracked.get(signal);
    if (existing) {
      existing.jobs.add(job);
      return;
    }
    const jobs = new Set<Job>([job]);
    const listener = () => {
      const reason = abortReason(signal);
      for (const pending of [...jobs]) pending.abort(reason);
    };
    tracked.set(signal, { listener, jobs });
    signal.addEventListener("abort", listener, { once: true });
  };

  const untrack = (signal: AbortSignal, job: Job) => {
    const entry = tracked.get(signal);
    if (!entry) return;
    entry.jobs.delete(job);
    if (entry.jobs.size === 0) {
      // Si el signal ya se abortó, el listener (once) ya se consumió: no hace
      // falta (ni conviene) removerlo en pleno dispatch del evento "abort".
      if (!signal.aborted) signal.removeEventListener("abort", entry.listener);
      tracked.delete(signal);
    }
  };

  const pool = <T>(fn: PoolTask<T>, options?: PoolRunOptions): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const signal = options?.signal;

      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }

      let started = false;
      let settled = false;

      const settleOnce = (settle: () => void) => {
        if (settled) return;
        settled = true;
        if (signal) untrack(signal, job);
        settle();
      };

      const job: Job = {
        abort(reason) {
          if (!started) {
            const i = queue.indexOf(job);
            if (i !== -1) queue.splice(i, 1);
          }
          settleOnce(() => reject(reason));
        },
        start() {
          started = true;
          activeCount++;

          let task: Promise<T>;
          try {
            task = Promise.resolve(fn(signal));
          } catch (err) {
            task = Promise.reject(err);
          }

          // Libera el slot ANTES de resolver/rechazar el wrapper: cuando el
          // caller retoma su await, activeCount ya refleja la realidad.
          const release = () => {
            activeCount--;
            pump();
          };

          task.then(
            (value) => {
              release();
              settleOnce(() => resolve(value));
            },
            (err) => {
              release();
              settleOnce(() => reject(err));
            },
          );
        },
      };

      if (signal) track(signal, job);
      queue.push(job);
      pump();
    });

  Object.defineProperties(pool, {
    activeCount: { get: () => activeCount },
    pendingCount: { get: () => queue.length },
    clear: {
      value() {
        while (queue.length > 0) {
          queue.shift()!.abort(abortLikeError("Pool descartado (clear)"));
        }
      },
    },
  });

  return pool as Pool;
}

/**
 * Mapeo concurrente acotado sobre un array de elementos.
 */
export async function pooledMap<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  concurrency: number,
  options?: PoolRunOptions,
): Promise<R[]> {
  const pool = createPool(concurrency);
  return Promise.all(items.map((item, index) => pool(() => fn(item, index), options)));
}
