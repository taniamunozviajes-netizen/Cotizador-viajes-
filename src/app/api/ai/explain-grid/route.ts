/**
 * POST /api/ai/explain-grid — recomendación IA sobre la grilla de UN destino.
 *
 * Recibe las combinaciones (salida × noches) de la grilla, arma el FactSheet cerrado
 * en el server, pide a la IA que recomiende qué combinación conviene y VALIDA que no
 * invente números; si algo falla, devuelve el fallback determinista. La IA solo narra.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { explainGrid, type GridOption } from "@/lib/ai/explainGrid";
import { runAiTurn } from "@/lib/ai/turnLog";
import { withRequest } from "@/lib/requestContext";

const optionSchema = z.object({
  departureDate: z.string().min(1).max(10),
  returnDate: z.string().min(1).max(10).optional(),
  nights: z.number().int().min(0).max(60),
  priceUsd: z.number(),
  stops: z.number().int().min(0),
  durationMinutes: z.number().nullable(),
  confidence: z.enum(["estimated", "confirmed"]).nullable().optional(),
});

const bodySchema = z.object({
  destination: z.string().min(1).max(8),
  options: z.array(optionSchema).min(1).max(40),
  question: z.string().max(500).optional(),
});

export const POST = withRequest("ai/explain-grid", async (req, rc) => {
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
          message: "Datos inválidos para recomendar sobre la grilla.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const result = await runAiTurn(rc, (turn) =>
    explainGrid(
    parsed.data.destination,
    parsed.data.options as GridOption[],
    turn.llm(),
    parsed.data.question,
  ));
  return NextResponse.json({ text: result.text, source: result.source });
});
