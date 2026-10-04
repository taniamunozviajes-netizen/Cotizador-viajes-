import { ApiError } from "@/lib/errors";

export interface HttpJsonOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  auth?: string;
  /**
   * Reintentos totales (default 2). Cubren 429 (espera `Retry-After`), 5xx y
   * errores de red (backoff exponencial con jitter). Un timeout o un 4xx NUNCA
   * se reintenta. Usar solo en operaciones idempotentes (búsquedas, lecturas).
   */
  maxRetries?: number;
  /** false = no reintenta 5xx ni errores de red (sí 429). Default true. */
  retryTransient?: boolean;
  /** Id del proveedor: viaja en el `ApiError` para culpar a la fuente correcta. */
  provider?: string;
  /**
   * Extrae el código de error propio del proveedor desde el cuerpo de una
   * respuesta no-2xx (ej. Ignav manda `{error:{code}}`). Si devuelve undefined
   * se usa el código genérico por status.
   */
  errorCode?: (status: number, bodyText: string) => string | undefined;
  /** Callback opcional de delay para testear o limitar espera */
  sleepFn?: (ms: number) => Promise<void>;
  /** Fuente de azar del jitter (0..1). Inyectable en tests. */
  random?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const BACKOFF_BASE_MS = 300;
const BACKOFF_CAP_MS = 3_000;
const JITTER_MS = 250;

/** URL sin query string: ahí viajan keys de algunos proveedores. */
function safeUrl(url: string): string {
  const i = url.indexOf("?");
  return i === -1 ? url : url.slice(0, i);
}

function genericCode(status: number): string {
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status >= 500) return "server_error";
  return "http_error";
}

/**
 * Cliente HTTP JSON centralizado para proveedores.
 * Timeout con AbortController real, cancelación del llamador, `Retry-After` en
 * 429, backoff con jitter en 5xx/red, y normalización a `ApiError` (con
 * `providerId` y `retryable`).
 */
export async function httpJson<T>(url: string, options: HttpJsonOptions = {}): Promise<T> {
  const {
    method = options.body ? "POST" : "GET",
    body,
    timeoutMs = 30_000,
    signal,
    headers = {},
    auth,
    maxRetries = 2,
    retryTransient = true,
    provider,
    errorCode,
    sleepFn = defaultSleep,
    random = Math.random,
  } = options;

  const where = safeUrl(url);
  const fail = (code: string, message: string, status?: number, retryable = false) =>
    new ApiError(code, message, status, { providerId: provider, retryable });
  const aborted = () => fail("aborted", "Cancelado por el llamador");
  const backoff = (attempt: number) =>
    Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_CAP_MS) + Math.floor(random() * JITTER_MS);

  let attempt = 0;

  while (attempt <= maxRetries) {
    if (signal?.aborted) throw aborted();

    const controller = new AbortController();
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    if (timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }

    const onCallerAbort = () => controller.abort();
    signal?.addEventListener("abort", onCallerAbort, { once: true });

    /** Espera (ms) antes del próximo intento; undefined = no reintentar. */
    let retryInMs: number | undefined;
    let failure: ApiError | undefined;

    try {
      const reqHeaders: Record<string, string> = {
        Accept: "application/json",
        ...headers,
      };

      if (body != null) {
        reqHeaders["Content-Type"] = "application/json";
      }

      if (auth) {
        reqHeaders["Authorization"] = auth.startsWith("Bearer ") ? auth : `Bearer ${auth}`;
      }

      const res = await fetch(url, {
        method,
        headers: reqHeaders,
        body: body != null ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: controller.signal,
      });

      if (res.ok) {
        try {
          return (await res.json()) as T;
        } catch {
          if (signal?.aborted) throw aborted();
          if (timedOut) throw fail("timeout", `Request a ${where} superó timeout de ${timeoutMs}ms`, 408);
          // 200 con cuerpo que no es JSON (ej. challenge HTML): reintentar no ayuda.
          throw fail("bad_response", `Respuesta no-JSON desde ${where}`, res.status);
        }
      }

      let errBody = "";
      try {
        errBody = await res.text();
      } catch {
        // sin cuerpo
      }
      const transient = res.status === 429 || res.status >= 500;
      const code = errorCode?.(res.status, errBody) ?? genericCode(res.status);
      failure = fail(code, `HTTP ${res.status} desde ${where}: ${errBody.slice(0, 300)}`, res.status, transient);

      if (attempt < maxRetries) {
        if (res.status === 429) {
          retryInMs = Math.min(parseRetryAfter(res.headers.get("retry-after")) * 1000, 10_000);
        } else if (res.status >= 500 && retryTransient) {
          retryInMs = backoff(attempt);
        }
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (signal?.aborted) throw aborted();
      if (timedOut) {
        // No se reintenta: ya gastó todo el tiempo que el llamador estaba dispuesto a esperar.
        throw fail("timeout", `Request a ${where} abortado por timeout (${timeoutMs}ms)`, 408, true);
      }
      failure = fail(
        "network_error",
        `Error de red contactando ${where}: ${(err as Error)?.message || String(err)}`,
        undefined,
        true,
      );
      if (attempt < maxRetries && retryTransient) retryInMs = backoff(attempt);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      signal?.removeEventListener("abort", onCallerAbort);
    }

    if (retryInMs === undefined) throw failure;
    attempt++;
    await sleepFn(retryInMs);
  }

  throw fail("rate_limit", `Excedido límite de reintentos para ${where}`, 429, true);
}

function parseRetryAfter(headerValue: string | null): number {
  if (!headerValue) return 1;
  const parsed = Number(headerValue);
  if (!Number.isNaN(parsed) && parsed > 0) {
    return parsed;
  }
  const dateParsed = Date.parse(headerValue);
  if (!Number.isNaN(dateParsed)) {
    const diff = Math.ceil((dateParsed - Date.now()) / 1000);
    return diff > 0 ? diff : 1;
  }
  return 1;
}
