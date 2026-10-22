/**
 * Registry de tools del copiloto (Fase 2, T2.2): UNA definición por tool, que usa el
 * agente de la app en proceso. `runTool` valida los argumentos con el schema estricto,
 * corre la tool y nunca lanza: devuelve un resultado tipado (ok o error con código),
 * con el estado nuevo y lo gastado.
 */

import type { z } from "zod";
import type { QuoteSearchState } from "../state";
import { providerTools } from "./providerTools";
import { stateTools } from "./stateTools";
import { ToolError, type ToolContext, type ToolDef, type ToolOutcome } from "./types";

// Cada tool tipa `run` con SU schema; en la lista se ven con el schema genérico
// (`runTool` valida con `input` antes de llamar a `run`).
export const TOOLS: ToolDef[] = [...stateTools, ...providerTools] as unknown as ToolDef[];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export function getTool(name: string): ToolDef | undefined {
  return BY_NAME.get(name);
}

/** Lo que costaría correr la tool con esos argumentos (0 si es gratis o no valida). */
export function estimateToolUsd(name: string, rawArgs: unknown): number {
  const tool = BY_NAME.get(name);
  if (!tool || tool.cost.kind !== "paid") return 0;
  const parsed = tool.input.safeParse(rawArgs ?? {});
  return parsed.success ? tool.cost.estimateUsd(parsed.data) : 0;
}

function issuesOf(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join(".") || "(args)"}: ${i.message}`).join("; ");
}

export async function runTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  const tool = BY_NAME.get(name);
  if (!tool) {
    return { ok: false, tool: name, error: { code: "unknown_tool", message: `No existe la tool "${name}".` }, state: ctx.state, spentUsd: 0 };
  }
  const parsed = tool.input.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      tool: name,
      error: { code: "invalid_args", message: issuesOf(parsed.error), details: parsed.error.flatten() },
      state: ctx.state,
      spentUsd: 0,
    };
  }
  try {
    const r = await tool.run(parsed.data, ctx);
    return { ok: true, tool: name, output: r.output, state: r.state, spentUsd: r.spentUsd ?? 0, warnings: r.warnings ?? [], ...(r.display ? { display: r.display } : {}) };
  } catch (err) {
    // Una tool paga que falló deja registrada la búsqueda (con su costo estimado) en
    // el estado que adjunta al error: el gasto del pedido nunca se subestima.
    const state = (err as { state?: QuoteSearchState }).state ?? ctx.state;
    const spentUsd = Math.max(0, state.budgetSpentUsd - ctx.state.budgetSpentUsd);
    const e = err instanceof ToolError ? err : new ToolError("provider_error", (err as Error)?.message ?? String(err));
    return { ok: false, tool: name, error: { code: e.code, message: e.message, details: e.details }, state, spentUsd };
  }
}
