/**
 * Llamador EN PROCESO de las rutas de la API para las tools del copiloto.
 *
 * El agente no hace HTTP a sí mismo: importa el handler `POST` de la misma ruta que
 * usan la web y el servidor MCP y le pasa un `Request` armado acá. Así la validación,
 * los topes, la caché y los proveedores son exactamente los mismos en las tres
 * superficies, sin duplicar lógica.
 */

import { ToolError, type ApiCaller, type ApiEventsCaller, type ApiPath } from "./types";

type RouteModule = { POST: (req: Request, args?: unknown) => Promise<Response> };

const ROUTES: Record<ApiPath, () => Promise<RouteModule>> = {
  "/api/flights": () => import("@/app/api/flights/route"),
  "/api/flights/discovery": () => import("@/app/api/flights/discovery/route"),
  "/api/flights/calendar": () => import("@/app/api/flights/calendar/route"),
  "/api/flights/verify": () => import("@/app/api/flights/verify/route"),
  "/api/flights/compare-markets": () => import("@/app/api/flights/compare-markets/route"),
  "/api/flights/compare-structures": () => import("@/app/api/flights/compare-structures/route"),
  "/api/flights/price-context": () => import("@/app/api/flights/price-context/route"),
  "/api/quote/research": () => import("@/app/api/quote/research/route"),
};

/**
 * La misma ruta en modo streaming (`?stream=true`): lee el SSE del handler y entrega cada
 * evento a medida que sale (la grilla de referencia primero, cada celda verificada después).
 */
export const inProcessApiEvents: ApiEventsCaller = async (path, body, signal, onEvent) => {
  const mod = await ROUTES[path]();
  const req = new Request(`http://copilot.internal${path}?stream=true`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const res = await mod.POST(req, undefined);
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; details?: unknown } };
    throw new ToolError(res.status === 422 || res.status === 400 ? "invalid_args" : "provider_error", data?.error?.message || `HTTP ${res.status} en ${path}`, data?.error?.details);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";
    for (const chunk of chunks) {
      const ev = chunk.split("\n").find((l) => l.startsWith("event:"));
      const data = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (ev && data) onEvent(ev.slice(6).trim(), JSON.parse(data.slice(5).trim()));
    }
  }
};

export const inProcessApi: ApiCaller = async (path, body, signal) => {
  const mod = await ROUTES[path]();
  const req = new Request(`http://copilot.internal${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const res = await mod.POST(req, undefined);
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: unknown } };
  if (!res.ok) {
    const code = res.status === 422 || res.status === 400 ? "invalid_args" : "provider_error";
    throw new ToolError(code, data?.error?.message || `HTTP ${res.status} en ${path}`, data?.error?.details);
  }
  return data;
};
