import { ApiError } from "@/lib/errors";

export interface HttpJsonOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  auth?: string;
  maxRetries?: number;
  /** Callback opcional de delay para testear o limitar espera */
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Cliente HTTP JSON centralizado para proveedores de vuelos.
 * Maneja timeouts con AbortController real, Retry-After en 429, y normalización a ApiError.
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
    sleepFn = defaultSleep,
  } = options;

  let attempt = 0;

  while (attempt <= maxRetries) {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    if (timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        controller.abort(new ApiError("timeout", `Request a ${url} superó timeout de ${timeoutMs}ms`, 408));
      }, timeoutMs);
    }

    const onCallerAbort = () => {
      controller.abort(signal?.reason ?? new ApiError("aborted", "Cancelado por el llamador"));
    };

    if (signal) {
      if (signal.aborted) {
        if (timeoutId) clearTimeout(timeoutId);
        throw signal.reason ?? new ApiError("aborted", "Cancelado por el llamador");
      }
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }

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
        signal: controller.signal,
      });

      if (!res.ok) {
        // Manejo de Rate Limit (429) con Retry-After
        if (res.status === 429 && attempt < maxRetries) {
          const retryAfterSec = parseRetryAfter(res.headers.get("retry-after"));
          const waitMs = Math.min(retryAfterSec * 1000, 10_000);
          attempt++;
          await sleepFn(waitMs);
          continue;
        }

        let errBody: string = "";
        try {
          errBody = await res.text();
        } catch {
          // ignore
        }

        const code =
          res.status === 429
            ? "rate_limit"
            : res.status === 401 || res.status === 403
            ? "unauthorized"
            : res.status === 404
            ? "not_found"
            : res.status >= 500
            ? "server_error"
            : "http_error";

        throw new ApiError(code, `HTTP ${res.status} desde ${url}: ${errBody.slice(0, 300)}`, res.status);
      }

      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      const isAbort =
        (err as { name?: string })?.name === "AbortError" ||
        controller.signal.aborted;

      if (isAbort) {
        if (signal?.aborted) {
          throw new ApiError("aborted", "Cancelado por el llamador");
        }
        throw new ApiError("timeout", `Request a ${url} abortado por timeout (${timeoutMs}ms)`, 408);
      }

      throw new ApiError("network_error", `Error de red contactando ${url}: ${(err as Error)?.message || String(err)}`);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener("abort", onCallerAbort);
      }
    }
  }

  throw new ApiError("rate_limit", `Excedido límite de reintentos para ${url}`, 429);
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
