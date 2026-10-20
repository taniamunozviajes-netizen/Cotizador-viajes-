/**
 * POST /api/ai/explain — explicación en lenguaje natural de los rankings (Fase F2).
 *
 * Recibe candidatos COMPACTOS (ya normalizados a USD por el cliente) + pesos
 * opcionales. Recomputa el scoring DETERMINISTA en el server (fuente de verdad del
 * FactSheet), llama a la IA (OpenRouter/Kimi K2) para narrar el trade-off y VALIDA
 * que no invente números; si algo falla, devuelve el fallback determinista.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { score } from "@/lib/scoring/engine";
import { resolveScoreDefaults } from "@/lib/scoring/config";
import { resolveWeights } from "@/lib/scoring/weights";
import { explain } from "@/lib/ai/explain";
import { runAiTurn } from "@/lib/ai/turnLog";
import type { ScoreCandidate } from "@/lib/scoring/types";
import { withRequest } from "@/lib/requestContext";

const candidateSchema = z.object({
  id: z.string(),
  priceUsd: z.number(),
  durationMinutes: z.number().nullable(),
  stops: z.number().int().min(0),
  overnight: z.boolean(),
  selfTransfer: z.boolean(),
  confidence: z.enum(["estimated", "confirmed"]).optional(),
  longestLayoverHours: z.number().min(0).nullable().optional(),
  hotelStars: z.number().nullable().optional(),
  hotelPriceUsd: z.number().nullable().optional(),
});

const bodySchema = z.object({
  candidates: z.array(candidateSchema).min(1).max(200),
  weights: z.record(z.string(), z.number()).optional(),
  question: z.string().max(500).optional(),
});

export const POST = withRequest("ai/explain", async (req, rc) => {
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
          message: "Datos inválidos para explicar.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const defaults = resolveScoreDefaults();
  const weights = resolveWeights({ ...defaults.profile.weights, ...parsed.data.weights });
  const ranking = score(parsed.data.candidates as ScoreCandidate[], { weights }, {
    premiumUplift: defaults.premiumUplift,
  });

  const result = await runAiTurn(rc, (turn) => explain(ranking, turn.llm(), parsed.data.question));
  return NextResponse.json({ text: result.text, source: result.source });
});
