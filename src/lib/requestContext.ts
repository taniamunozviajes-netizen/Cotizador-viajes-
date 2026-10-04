/**
 * Contexto por request de los route handlers: un `requestId` que viaja por los
 * logs y vuelve en el header `x-request-id`, un logger con ese id ya fijado y
 * el `signal` del request (se aborta cuando el cliente cancela o se desconecta).
 *
 *   export const POST = withRequest("flights/discovery", async (req, rc) => { … });
 */

import { log as rootLog, type Logger } from "@/lib/log";

export const REQUEST_ID_HEADER = "x-request-id";

export interface RequestContext {
  requestId: string;
  /** Nombre lógico de la ruta, ej. "flights/discovery". */
  route: string;
  log: Logger;
  signal: AbortSignal;
}

/** Id entrante aceptable (del MCP u otro cliente): corto y sin caracteres raros. */
const SAFE_ID = /^[A-Za-z0-9._-]{6,64}$/;

export function newRequestId(): string {
  return crypto.randomUUID();
}

/** Usa el `x-request-id` entrante si es seguro; si no, genera uno. */
export function requestIdFrom(req: Request | undefined): string {
  const incoming = req?.headers?.get(REQUEST_ID_HEADER)?.trim();
  return incoming && SAFE_ID.test(incoming) ? incoming : newRequestId();
}

export function createRequestContext(
  req: Request | undefined,
  route: string,
  logger: Logger = rootLog,
): RequestContext {
  const requestId = requestIdFrom(req);
  return {
    requestId,
    route,
    log: logger.child({ requestId, route }),
    signal: req?.signal ?? new AbortController().signal,
  };
}

type Handler<A> = (req: Request, rc: RequestContext, args: A) => Response | Promise<Response>;

export interface WithRequestOptions {
  logger?: Logger;
  now?: () => number;
}

/**
 * Envuelve un route handler: crea el contexto, devuelve `x-request-id` y deja
 * una línea `http.request` con status y duración (en streams, hasta los headers).
 */
export function withRequest<A = unknown>(
  route: string,
  handler: Handler<A>,
  options: WithRequestOptions = {},
): (req: Request, args: A) => Promise<Response> {
  const now = options.now ?? Date.now;
  return async (req, args) => {
    const rc = createRequestContext(req, route, options.logger);
    const started = now();
    const method = req?.method ?? "GET";
    try {
      const res = await handler(req, rc, args);
      try {
        res.headers.set(REQUEST_ID_HEADER, rc.requestId);
      } catch {
        // headers inmutables (respuesta ajena): el id igual queda en el log
      }
      const stream = (res.headers.get("content-type") ?? "").startsWith("text/event-stream");
      const fields = { method, status: res.status, ms: now() - started, ...(stream ? { stream: true } : {}) };
      if (res.status >= 500) rc.log.error("http.request", fields);
      else rc.log.info("http.request", fields);
      return res;
    } catch (err) {
      rc.log.error("http.request", { method, status: 500, ms: now() - started, error: err });
      throw err;
    }
  };
}
