/**
 * Orquestador de búsqueda-por-fecha (Fase F0.4) — resiliencia UNIFICADA para las
 * rutas de calendario / matriz / descubrimiento.
 *
 * Antes, esas 3 rutas hacían `cached(...) + try/catch {}` en silencio: un proveedor
 * caído se golpeaba en cada request y sus fallos NO aparecían en el semáforo (P4 de
 * la auditoría). Este módulo aplica, por cada intento de fuente y con el MISMO
 * mecanismo del agregador de la búsqueda principal (`aggregate.ts`):
 *   - CIRCUIT-BREAKER: si el circuito del proveedor está abierto, ni se llama.
 *   - MÉTRICAS: registra ok/empty/timeout/error + latencia (alimenta el semáforo).
 *   - TIMEOUT (backstop): límite generoso para que una fuente colgada no quede
 *     esperando para siempre (no reemplaza los timeouts internos de cada fuente;
 *     los respalda). La afinación fina de estos valores es F0.4b.
 *
 * `tryDateSource` NUNCA lanza: devuelve el resultado si trajo datos, o `null`
 * (circuito abierto / sin datos / falló) para que la cascada siga con la próxima
 * fuente, igual que hoy — pero ahora dejando huella en las métricas.
 */

import { isCircuitOpen, recordProviderCall, type ProviderStatus } from "./metrics";

/** Timeout backstop por defecto para fuentes RESERVABLES (loops/fan-out). */
export const BOOKABLE_TIMEOUT_MS = 60_000;
/** Timeout backstop por defecto para fuentes de REFERENCIA (sweeps/native, lentas). */
export const REFERENCE_TIMEOUT_MS = 240_000;

/** Error interno para señalar timeout del orquestador (distinto del error de la fuente). */
class SourceTimeout extends Error {}

/** Corre `fn` con un límite de tiempo; rechaza con SourceTimeout si se pasa. */
export function withTimeout<T>(fn: () => Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SourceTimeout()), ms);
    fn().then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Clasifica un error en un status tipado para métricas. */
export function statusFromError(err: unknown): ProviderStatus {
  if (err instanceof SourceTimeout) return "timeout";
  const name = (err as { name?: string })?.name;
  if (name === "AbortError") return "timeout";
  const code = (err as { code?: string })?.code;
  if (code === "rate_limit") return "rate_limited";
  return "error";
}

function errorMessage(err: unknown): string {
  if (err instanceof SourceTimeout) return "timeout";
  if (err instanceof Error) return err.message.slice(0, 200);
  return String(err).slice(0, 200);
}

/** Un intento de fuente dentro de una cascada de búsqueda-por-fecha. */
export interface SourceAttempt<T> {
  /** Id del proveedor (para métricas + breaker). Ej. "gflights", "itamx", "ignav". */
  id: string;
  /** Timeout backstop (ms). Default según sea reservable o referencia. */
  timeoutMs?: number;
  /** true si el proveedor es reservable (elige el timeout default y no afecta nada más). */
  bookable?: boolean;
  /** La ejecución de la fuente (típicamente `() => cached(key, ttl, fn)`). */
  run: () => Promise<T>;
  /** ¿El resultado trae datos utilizables? Distingue "ok" de "empty". */
  hasData: (v: T) => boolean;
}

/** Qué pasó con un intento de fuente (para mostrarlo, no solo para métricas). */
export interface SourceOutcome {
  id: string;
  status: ProviderStatus;
  /** Código del error de la fuente ("sidecar_unreachable", "blocked", "timeout"…). */
  code?: string;
  error?: string | null;
  /** Latencia (null si no se llamó: circuito abierto). */
  ms: number | null;
}

/**
 * Ejecuta un intento con breaker + timeout + métricas y devuelve, además del
 * resultado, QUÉ pasó (`outcome`). `value` es null si el circuito está abierto, si
 * no trajo datos, o si falló. NO lanza: la cascada continúa con la próxima fuente.
 */
export async function runDateSource<T>(a: SourceAttempt<T>): Promise<{ value: T | null; outcome: SourceOutcome }> {
  if (isCircuitOpen(a.id)) {
    recordProviderCall(a.id, "skipped", null);
    return { value: null, outcome: { id: a.id, status: "skipped", ms: null } };
  }
  const timeout = a.timeoutMs ?? (a.bookable ? BOOKABLE_TIMEOUT_MS : REFERENCE_TIMEOUT_MS);
  const started = Date.now();
  try {
    const v = await withTimeout(a.run, timeout);
    const ok = a.hasData(v);
    const ms = Date.now() - started;
    recordProviderCall(a.id, ok ? "ok" : "empty", ms, null, undefined, {
      emptyOpensCircuit: !a.bookable,
    });
    return { value: ok ? v : null, outcome: { id: a.id, status: ok ? "ok" : "empty", ms } };
  } catch (err) {
    const ms = Date.now() - started;
    const status = statusFromError(err);
    const error = errorMessage(err);
    recordProviderCall(a.id, status, ms, error);
    const code = err instanceof SourceTimeout ? "timeout" : (err as { code?: string })?.code;
    return {
      value: null,
      outcome: { id: a.id, status, code: typeof code === "string" ? code : undefined, error, ms },
    };
  }
}

/** Como `runDateSource`, para quien solo necesita el resultado (o null). */
export async function tryDateSource<T>(a: SourceAttempt<T>): Promise<T | null> {
  return (await runDateSource(a)).value;
}
