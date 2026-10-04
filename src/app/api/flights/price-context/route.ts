/**
 * POST /api/flights/price-context (Fase F7).
 *
 * Contextualiza un precio en USD contra el histórico propio de observaciones
 * de la ruta. Responde si está alto o bajo con mediciones, no corazonadas.
 *
 * Si no hay muestra suficiente (minPoints), devuelve source: "none" con la
 * razón (no-data o sample-too-small) y el sampleSize real. Sin datos no se
 * inventa un percentil sobre cuatro puntos.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { ownHistoryPort } from "@/lib/flights/priceIntelligence/ownHistory";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({
  origin: z.string().length(3),
  destination: z.string().length(3),
  priceUsd: z.number().positive(),
  departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lookbackDays: z.number().int().min(1).max(365).optional(),
  minPoints: z.number().int().min(1).max(100).optional(),
});

export const POST = withRequest("flights/price-context", async (req) => {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "invalid_json", message: "JSON inválido en el cuerpo de la solicitud." } },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Parámetros de contexto de precio inválidos.",
          details: parsed.error.format(),
        },
      },
      { status: 400 },
    );
  }

  try {
    const context = await ownHistoryPort.context({
      origin: parsed.data.origin.toUpperCase(),
      destination: parsed.data.destination.toUpperCase(),
      priceUsd: parsed.data.priceUsd,
      departureDate: parsed.data.departureDate,
      lookbackDays: parsed.data.lookbackDays,
      minPoints: parsed.data.minPoints,
    });
    return NextResponse.json({ context });
  } catch (err) {
    return NextResponse.json(
      {
        error: {
          code: "price_context_failed",
          message: err instanceof Error ? err.message : "Error al obtener contexto de precio.",
        },
      },
      { status: 500 },
    );
  }
});
