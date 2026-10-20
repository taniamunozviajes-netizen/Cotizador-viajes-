/**
 * POST /api/ai/explain-research — narrativa IA de la comparación por destino (Fase 2).
 *
 * Recibe los CAMPEONES compactos (destino + precio USD + señal de vuelo). Arma el
 * FactSheet cerrado en el server, llama a la IA para narrar el trade-off entre
 * destinos y VALIDA que no invente números; si algo falla, devuelve el fallback
 * determinista. La IA solo narra; los números son del sistema.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { explainResearch, type ChampionInput } from "@/lib/ai/explainResearch";
import { runAiTurn } from "@/lib/ai/turnLog";
import { withRequest } from "@/lib/requestContext";

const championSchema = z.object({
  destination: z.string().min(1).max(8),
  priceUsd: z.number(),
  stops: z.number().int().min(0),
  durationMinutes: z.number().nullable(),
  confidence: z.enum(["estimated", "confirmed"]).nullable().optional(),
  opportunity: z.boolean().optional(),
});

const bodySchema = z.object({
  champions: z.array(championSchema).min(1).max(20),
  /** Pregunta libre del vendedor en el chat (opcional). La IA la responde sobre los datos. */
  question: z.string().max(500).optional(),
});

export const POST = withRequest("ai/explain-research", async (req, rc) => {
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
          message: "Datos inválidos para explicar el research.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const result = await runAiTurn(rc, (turn) =>
    explainResearch(
    parsed.data.champions as ChampionInput[],
    turn.llm(),
    parsed.data.question,
  ));
  return NextResponse.json({ text: result.text, source: result.source });
});
