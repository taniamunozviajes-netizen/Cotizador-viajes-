/**
 * Logger estructurado: una línea JSON por evento, a stdout.
 *
 *   {"ts":"…","level":"info","event":"provider.call","requestId":"…","provider":"ignav","op":"search","status":"ok","ms":812}
 *
 * - Nivel por env `LOG_LEVEL` (debug | info | warn | error | silent). Default
 *   `info`; en tests (Vitest) `silent` para no ensuciar la salida.
 * - Sin secretos: las claves sensibles se reemplazan por "[redacted]" y a toda
 *   URL se le quita el query string (ahí viajan keys de algunos providers).
 * - `child()` fija campos (ej. `requestId`) para todas las líneas siguientes.
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** Logger con campos fijos sumados a cada línea. */
  child(fields: LogFields): Logger;
}

export interface LoggerOptions {
  /** Nivel mínimo. Si se omite, se lee de `LOG_LEVEL` en cada llamada. */
  level?: LogLevel;
  /** Destino de cada línea (default: stdout). Inyectable en tests. */
  sink?: (line: string) => void;
  now?: () => Date;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

const SENSITIVE_KEY = /authorization|api[-_]?key|^key$|token|secret|password|cookie|credential/i;
const URL_WITH_QUERY = /(https?:\/\/[^\s?#"']+)\?[^\s"']*/g;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const MAX_STRING = 500;
const MAX_DEPTH = 4;

function envLevel(): LogLevel {
  const raw = (process.env.LOG_LEVEL ?? "").trim().toLowerCase();
  if (raw in ORDER) return raw as LogLevel;
  return process.env.VITEST ? "silent" : "info";
}

/** Limpia un string: sin query strings de URLs, sin bearer tokens, acotado. */
export function redactString(value: string): string {
  const clean = value.replace(URL_WITH_QUERY, "$1?[redacted]").replace(BEARER, "Bearer [redacted]");
  return clean.length > MAX_STRING ? `${clean.slice(0, MAX_STRING)}…` : clean;
}

/** Copia serializable y sin secretos de un valor arbitrario. */
export function redact(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value instanceof Error) {
    const e = value as Error & { code?: unknown; status?: unknown };
    return {
      name: e.name,
      message: redactString(e.message),
      ...(e.code !== undefined ? { code: e.code } : {}),
      ...(e.status !== undefined ? { status: e.status } : {}),
    };
  }
  if (depth >= MAX_DEPTH) return "[…]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out: LogFields = {};
  for (const [k, v] of Object.entries(value as LogFields)) {
    out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

export function createLogger(options: LoggerOptions = {}, bound: LogFields = {}): Logger {
  const sink = options.sink ?? ((line: string) => console.log(line));
  const now = options.now ?? (() => new Date());

  const emit = (level: Exclude<LogLevel, "silent">, event: string, fields?: LogFields) => {
    if (ORDER[level] < ORDER[options.level ?? envLevel()]) return;
    const body = redact({ ...bound, ...fields }) as LogFields;
    let line: string;
    try {
      line = JSON.stringify({ ts: now().toISOString(), level, event, ...body });
    } catch {
      // Referencias circulares u otro valor no serializable: nunca romper al caller.
      line = JSON.stringify({ ts: now().toISOString(), level, event, logError: "unserializable" });
    }
    sink(line);
  };

  return {
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    child: (fields) => createLogger(options, { ...bound, ...fields }),
  };
}

/** Logger del proceso. */
export const log: Logger = createLogger();
