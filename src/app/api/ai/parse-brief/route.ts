/**
 * POST /api/ai/parse-brief — interpreta el brief del cliente (Fase F3).
 *
 * Recibe un texto libre ("barato pero sin escalas largas y buenos horarios") y
 * devuelve un PreferenceProfile estructurado (pesos + restricciones) para alimentar
 * el motor de scoring determinista. La IA solo INTERPRETA la intención; si falla o
 * no hay key, cae a la heurística determinista. Nunca calcula precios.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBrief } from "@/lib/ai/parseBrief";
import { callOpenRouter } from "@/lib/ai/openrouter";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({
  brief: z.string().min(1).max(1000),
});

export const POST = withRequest("ai/parse-brief", async (req) => {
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
          message: "Escribí el pedido del cliente.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const { profile, source } = await parseBrief(parsed.data.brief, callOpenRouter);
  return NextResponse.json({
    weights: profile.weights,
    constraints: profile.constraints ?? {},
    source,
  });
});
