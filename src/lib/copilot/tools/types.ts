/**
 * Contrato de las tools del copiloto (Fase 2, T2.2). Cada tool declara:
 *  - `input`: schema zod ESTRICTO (una clave desconocida es un error, no se ignora);
 *  - `cost`: free | paid (con estimador en US$, para el tope por pedido) |
 *    quote-mutation (propone un cambio a la cotización: nunca se aplica solo, vuelve
 *    como cambio pendiente que la UI muestra y el vendedor confirma);
 *  - `readOnly`: true si no modifica el estado del copiloto.
 *
 * Las tools no hablan con el LLM: reciben argumentos ya parseados y devuelven datos
 * (con ids) y el estado nuevo. El orquestador (Fase 3) decide qué llamar.
 */

import type { z } from "zod";
import type { FlightResult } from "@/lib/flights/types";
import type { QuoteIntent } from "@/lib/quote/session";
import type { QuoteSearchState } from "../state";

/** Rutas de la API que las tools reusan (las mismas que llama el servidor MCP). */
export type ApiPath =
  | "/api/flights"
  | "/api/flights/discovery"
  | "/api/flights/calendar"
  | "/api/flights/verify"
  | "/api/flights/compare-markets"
  | "/api/flights/compare-structures"
  | "/api/flights/price-context"
  | "/api/quote/research";

/** POST a una ruta de la API. Lanza `ToolError` si la ruta responde con error. */
export type ApiCaller = (path: ApiPath, body: unknown, signal?: AbortSignal) => Promise<unknown>;

/**
 * POST a una ruta en modo STREAMING (`?stream=true`, SSE): cada evento llega por
 * `onEvent` a medida que sale. Resuelve al cerrar el stream.
 */
export type ApiEventsCaller = (path: ApiPath, body: unknown, signal: AbortSignal | undefined, onEvent: (event: string, data: unknown) => void) => Promise<void>;

export interface ToolContext {
  state: QuoteSearchState;
  /** La intención de la cotización (ruta, fechas, pax): vive en la sesión v2. */
  trip: QuoteIntent;
  api: ApiCaller;
  /** "Hoy" YYYY-MM-DD (guardas de fechas). */
  today: string;
  /** Instante ISO de esta llamada (fecha de las búsquedas). */
  now: string;
  /** Id corto para registros nuevos. */
  newId: (prefix: string) => string;
  signal?: AbortSignal;
  /**
   * Resultados PARCIALES para el workspace mientras la tool sigue (una fecha que ya
   * volvió, la fuente rápida de un calendario). La UI los suma; no van al modelo.
   */
  onDisplay?: (d: ToolDisplay) => void;
  /** Llamador en streaming (si no está, la tool usa `api` y espera la respuesta entera). */
  apiEvents?: ApiEventsCaller;
  /**
   * Instante (epoch ms) en que la tool tiene que devolver lo que tenga: una fuente lenta
   * no tira el turno. Lo que falta sigue con `defer`.
   */
  deadline?: number;
  /**
   * Trabajo que sigue DESPUÉS de que la tool devolvió (la fuente lenta): sus resultados
   * van a la pestaña por `onDisplay` aunque la respuesta del chat ya haya salido.
   * `describe` dice qué llegó tarde (para la actividad).
   */
  defer?: (work: Promise<unknown>, describe: () => string) => void;
}

export type ToolErrorCode = "unknown_tool" | "invalid_args" | "guard" | "not_found" | "provider_error" | "timeout";

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

/**
 * Lo que una tool deja para MOSTRAR en el workspace (pestañas Vuelos / Fechas), con
 * los mismos datos que una búsqueda manual: así la vendedora comprueba en la pestaña
 * todo lo que el copiloto encontró, no solo las tarjetas del chat. No va al modelo.
 */
export type ToolDisplay =
  | { kind: "flights"; searchId: string; tool: string; params: Record<string, unknown>; results: FlightResult[]; total: number }
  | { kind: "grid"; searchId: string; tool: string; params: Record<string, unknown>; grid: Record<string, unknown>; partial?: boolean }
  | { kind: "calendar"; searchId: string; tool: string; params: Record<string, unknown>; calendar: Record<string, unknown> };

export interface ToolRun<O> {
  output: O;
  /** Estado nuevo (el mismo objeto si la tool no lo tocó). */
  state: QuoteSearchState;
  /** Lo que se gastó de verdad en proveedores (US$). */
  spentUsd?: number;
  warnings?: string[];
  /** Resultados para el workspace (no van al modelo). */
  display?: ToolDisplay;
}

export interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny, O = unknown> {
  name: string;
  description: string;
  input: S;
  cost: { kind: "free" } | { kind: "paid"; estimateUsd: (args: z.output<S>) => number } | { kind: "quote-mutation" };
  readOnly: boolean;
  /**
   * Ruta de la API que ejecuta la tool (null si es local al estado). La comparte con
   * la tool del mismo nombre del servidor MCP (ver el test de paridad).
   */
  apiPath: ApiPath | null;
  run(args: z.output<S>, ctx: ToolContext): Promise<ToolRun<O>>;
}

export type ToolOutcome =
  | { ok: true; tool: string; output: unknown; state: QuoteSearchState; spentUsd: number; warnings: string[]; display?: ToolDisplay }
  | {
      ok: false;
      tool: string;
      error: { code: ToolErrorCode; message: string; details?: unknown };
      state: QuoteSearchState;
      spentUsd: number;
    };

/** Ayuda de tipado: conserva el tipo del schema en `run` y `estimateUsd`. */
export function defineTool<S extends z.ZodTypeAny, O>(def: ToolDef<S, O>): ToolDef<S, O> {
  return def;
}
