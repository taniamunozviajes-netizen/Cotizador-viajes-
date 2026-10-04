/**
 * Métricas y circuit-breaker por proveedor de vuelos (patrón inspirado en trvl).
 *
 * En vez de descartar en silencio cuando un proveedor falla, registramos QUÉ pasó
 * (status tipado), cuánto tardó (latencia) y cuántas veces salió bien/mal. Con eso
 * alimentamos:
 *   - el circuit-breaker (si un proveedor falla seguido, se lo saltea un rato), y
 *   - el semáforo/panel de configuración (Fase 4).
 *
 * Estado EN MEMORIA (por proceso). No se persiste: se reinicia con el server. Es
 * suficiente para operación/diagnóstico en vivo.
 */

export type ProviderStatus =
  | "ok" // trajo resultados
  | "empty" // respondió pero sin resultados
  | "timeout" // se pasó del timeout
  | "rate_limited" // el proveedor devolvió 429 / rate limit
  | "error" // cualquier otro fallo
  | "skipped"; // no se llamó (circuito abierto)

/** Un status cuenta como "sano" si el proveedor respondió (con o sin resultados). */
export function isHealthyStatus(s: ProviderStatus): boolean {
  return s === "ok" || s === "empty";
}

interface ProviderMetric {
  calls: number;
  ok: number;
  failed: number;
  totalLatencyMs: number;
  lastLatencyMs: number | null;
  lastStatus: ProviderStatus | null;
  lastError: string | null;
  lastUsedAt: number | null;
  consecutiveFailures: number;
  consecutiveEmpty: number;
  circuitOpenUntil: number | null;
  /** Última falla REAL (no se borra con el siguiente ok): para diagnosticar. */
  lastFailure: ProviderFailure | null;
  /**
   * Requests que de verdad salieron hacia el proveedor (cada `search` real, también
   * las verificaciones de la grilla, que no pasan por el agregador). Base del gasto
   * estimado; no afecta al breaker.
   */
  realCalls: number;
}

export interface ProviderFailure {
  status: ProviderStatus;
  error: string | null;
  /** Epoch ms. */
  at: number;
}

export interface RecordOptions {
  /**
   * ¿Una racha de respuestas vacías abre el circuito? Default true (fuentes de
   * referencia: vacío suele ser bloqueo anti-bot). En una fuente RESERVABLE se pasa
   * false: una ruta que de verdad no tiene vuelos no debe apagar a Ignav 60 s.
   */
  emptyOpensCircuit?: boolean;
}

/** Fallos consecutivos antes de abrir el circuito. */
export const FAILURE_THRESHOLD = 3;
/** Respuestas vacías consecutivas antes de abrir el circuito (ej. proveedor bloqueado). */
export const EMPTY_THRESHOLD = 5;
/** Cuánto queda abierto el circuito (ms) antes de reintentar. */
export const CIRCUIT_COOLDOWN_MS = 60_000;

// El store va en globalThis para que sea el MISMO entre route handlers de Next
// (cada route se compila en un bundle separado y no comparte estado de módulo) y
// que sobreviva al HMR en dev.
const globalStore = globalThis as unknown as {
  __flightProviderMetrics?: Map<string, ProviderMetric>;
};
const store: Map<string, ProviderMetric> =
  globalStore.__flightProviderMetrics ?? (globalStore.__flightProviderMetrics = new Map());

function blank(): ProviderMetric {
  return {
    calls: 0,
    ok: 0,
    failed: 0,
    totalLatencyMs: 0,
    lastLatencyMs: null,
    lastStatus: null,
    lastError: null,
    lastUsedAt: null,
    consecutiveFailures: 0,
    consecutiveEmpty: 0,
    circuitOpenUntil: null,
    lastFailure: null,
    realCalls: 0,
  };
}

function entry(id: string): ProviderMetric {
  let m = store.get(id);
  if (!m) {
    m = blank();
    store.set(id, m);
  }
  return m;
}

/**
 * Registra el resultado de una llamada a un proveedor. `latencyMs` es null para
 * "skipped" (no se llamó). Abre el circuito tras FAILURE_THRESHOLD fallos seguidos.
 */
export function recordProviderCall(
  id: string,
  status: ProviderStatus,
  latencyMs: number | null,
  error?: string | null,
  now: number = Date.now(),
  options: RecordOptions = {},
): void {
  const m = entry(id);
  m.lastStatus = status;
  m.lastError = error ?? null;

  if (status === "skipped") return; // no cuenta como llamada real

  m.calls += 1;
  m.lastUsedAt = now;
  if (latencyMs != null) {
    m.lastLatencyMs = latencyMs;
    m.totalLatencyMs += latencyMs;
  }

  if (status === "empty") {
    m.ok += 1;
    m.consecutiveFailures = 0;
    m.consecutiveEmpty += 1;
    if (options.emptyOpensCircuit !== false && m.consecutiveEmpty >= EMPTY_THRESHOLD) {
      m.circuitOpenUntil = now + CIRCUIT_COOLDOWN_MS;
    }
  } else if (status === "ok") {
    m.ok += 1;
    m.consecutiveFailures = 0;
    m.consecutiveEmpty = 0;
    m.circuitOpenUntil = null;
  } else {
    m.failed += 1;
    m.lastFailure = { status, error: error ?? null, at: now };
    m.consecutiveEmpty = 0;
    m.consecutiveFailures += 1;
    if (m.consecutiveFailures >= FAILURE_THRESHOLD) {
      m.circuitOpenUntil = now + CIRCUIT_COOLDOWN_MS;
    }
  }
}

/** Cuenta un request real al proveedor (para el gasto estimado). */
export function countRealCall(id: string): void {
  entry(id).realCalls += 1;
}

/** ¿El circuito de este proveedor está abierto (hay que saltearlo)? */
export function isCircuitOpen(id: string, now: number = Date.now()): boolean {
  const m = store.get(id);
  return m?.circuitOpenUntil != null && m.circuitOpenUntil > now;
}

export interface ProviderMetricView {
  id: string;
  calls: number;
  ok: number;
  failed: number;
  /** 0..1 (null si nunca se llamó). */
  successRate: number | null;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastStatus: ProviderStatus | null;
  lastError: string | null;
  lastUsedAt: number | null;
  /** Última falla real, aunque después haya habido llamadas exitosas. */
  lastFailure: ProviderFailure | null;
  /** Requests reales al proveedor (incluye verificaciones); base del gasto estimado. */
  realCalls: number;
  circuitOpen: boolean;
  /** ms hasta que el circuito se cierre (0 si está cerrado). */
  circuitCooldownMs: number;
  /** Semáforo derivado para la UI. */
  health: "green" | "yellow" | "red" | "unknown";
}

function healthOf(m: ProviderMetric, circuitOpen: boolean): ProviderMetricView["health"] {
  if (m.calls === 0) return "unknown";
  if (circuitOpen) return "red";
  if (m.lastStatus && !isHealthyStatus(m.lastStatus)) return "yellow";
  return "green";
}

/** Vista de un proveedor (o vacía si no tiene métricas todavía). */
export function providerMetric(id: string, now: number = Date.now()): ProviderMetricView {
  const m = store.get(id) ?? blank();
  const circuitOpen = m.circuitOpenUntil != null && m.circuitOpenUntil > now;
  return {
    id,
    calls: m.calls,
    ok: m.ok,
    failed: m.failed,
    successRate: m.calls > 0 ? m.ok / m.calls : null,
    avgLatencyMs: m.calls > 0 ? Math.round(m.totalLatencyMs / m.calls) : null,
    lastLatencyMs: m.lastLatencyMs,
    lastStatus: m.lastStatus,
    lastError: m.lastError,
    lastUsedAt: m.lastUsedAt,
    lastFailure: m.lastFailure,
    realCalls: m.realCalls,
    circuitOpen,
    circuitCooldownMs: circuitOpen ? (m.circuitOpenUntil as number) - now : 0,
    health: healthOf(m, circuitOpen),
  };
}

/** Snapshot de varios proveedores (para el panel/health endpoint). */
export function providerMetrics(ids: string[], now: number = Date.now()): ProviderMetricView[] {
  return ids.map((id) => providerMetric(id, now));
}

/** Limpia métricas (para tests o reset manual). */
export function resetMetrics(id?: string): void {
  if (id) store.delete(id);
  else store.clear();
}
