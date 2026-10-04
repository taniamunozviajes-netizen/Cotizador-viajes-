/**
 * POST /api/ai/suggest-destinations — la IA propone destinos candidatos (Fase 2).
 *
 * Recibe el pedido abierto del vendedor ("Europa, playa, barato") y devuelve una
 * lista de IATAs candidatos + la fuente (ai|fallback). La IA solo propone destinos;
 * el humano confirma en chips y el research (determinista) los precia. Sin key/LLM
 * caído → fallback determinista (diccionario región/tema→IATA).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { suggestDestinations } from "@/lib/ai/suggestDestinations";
import { callOpenRouter } from "@/lib/ai/openrouter";
import { openRouterConfig } from "@/lib/config";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({
  brief: z.string().min(1).max(1000),
  max: z.number().int().min(1).max(10).optional(),
});

export const POST = withRequest("ai/suggest-destinations", async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Pedido inválido para sugerir destinos.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  // JSON estructurado corto → un poco más de tokens que la narración de explain.
  const cfg = openRouterConfig();
  const aiConfigured = cfg.useMock || Boolean(cfg.apiKey);
  const caller = aiConfigured
    ? (system: string, user: string) => callOpenRouter(system, user, { maxTokens: 120 })
    : undefined;

  const result = await suggestDestinations(parsed.data.brief, caller, parsed.data.max);
  return NextResponse.json({ ...result, aiConfigured });
});
