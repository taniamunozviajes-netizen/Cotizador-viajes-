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
import type { QuoteIntent } from "@/lib/quote/session";
import type { QuoteSearchState } from "../state";

/** Rutas de la API que las tools reusan (las mismas que llama el servidor MCP). */
export type ApiPath =
  | "/api/flights"
  | "/api/flights/discovery"
  | "/api/flights/verify"
  | "/api/flights/compare-markets"
  | "/api/flights/compare-structures"
  | "/api/flights/price-context"
  | "/api/quote/research";

/** POST a una ruta de la API. Lanza `ToolError` si la ruta responde con error. */
export type ApiCaller = (path: ApiPath, body: unknown, signal?: AbortSignal) => Promise<unknown>;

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
}

export type ToolErrorCode = "unknown_tool" | "invalid_args" | "guard" | "not_found" | "provider_error";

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

export interface ToolRun<O> {
  output: O;
  /** Estado nuevo (el mismo objeto si la tool no lo tocó). */
  state: QuoteSearchState;
  /** Lo que se gastó de verdad en proveedores (US$). */
  spentUsd?: number;
  warnings?: string[];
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
  | { ok: true; tool: string; output: unknown; state: QuoteSearchState; spentUsd: number; warnings: string[] }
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
