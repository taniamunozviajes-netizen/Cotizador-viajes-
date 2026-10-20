/**
 * POST /api/ai/grid-chat — la IA decide sobre la grilla: responder o desplegar el bot.
 *
 * Recibe las combinaciones de la grilla + el pedido del vendedor. La IA elige la
 * acción ('answer' | 'deploy_bot'); el frontend la ejecuta (muestra la respuesta o
 * corre el research). Guarda anti-alucinación en el server (solo números del
 * FactSheet). Fallback determinista si la IA no está o devuelve algo inválido.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { routeGridChat } from "@/lib/ai/gridChat";
import type { GridOption } from "@/lib/ai/explainGrid";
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
  // Puede venir VACÍO: si la grilla no trajo precios, la IA igual puede desplegar el bot.
  options: z.array(optionSchema).max(40),
  message: z.string().min(1).max(500),
});

export const POST = withRequest("ai/grid-chat", async (req, rc) => {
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
          message: "Datos inválidos para el chat de la grilla.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const result = await runAiTurn(rc, (turn) =>
    routeGridChat(
    parsed.data.destination,
    parsed.data.options as GridOption[],
    parsed.data.message,
    turn.llm(),
  ));
  return NextResponse.json(result);
});
