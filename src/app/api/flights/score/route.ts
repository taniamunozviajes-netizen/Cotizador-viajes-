/**
 * POST /api/flights/score — rankea candidatos con el motor DETERMINISTA (Fase F1).
 *
 * Expuesto para consumidores externos (ej. el servidor MCP → Claude Desktop) y para
 * la web. Recibe candidatos ya normalizados a USD + pesos opcionales; devuelve las 4
 * vistas nombradas (Cheapest / Best Value / Best Schedule / Best Overall). Sin IA:
 * cálculo puro y reproducible.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { score } from "@/lib/scoring/engine";
import { resolveScoreDefaults } from "@/lib/scoring/config";
import { resolveWeights } from "@/lib/scoring/weights";
import type { ScoreCandidate } from "@/lib/scoring/types";
import { withRequest } from "@/lib/requestContext";

const candidateSchema = z.object({
  id: z.string(),
  priceUsd: z.number(),
  durationMinutes: z.number().nullable(),
  stops: z.number().int().min(0),
  overnight: z.boolean().default(false),
  selfTransfer: z.boolean().default(false),
  confidence: z.enum(["estimated", "confirmed"]).optional(),
  longestLayoverHours: z.number().min(0).nullable().optional(),
  hotelStars: z.number().nullable().optional(),
  hotelPriceUsd: z.number().nullable().optional(),
});

const constraintsSchema = z
  .object({
    maxStops: z.number().nullable(),
    maxLayoverHours: z.number().nullable(),
    budgetUsdMax: z.number().nullable(),
    budgetPer: z.enum(["person", "total"]),
    noSelfTransfer: z.boolean(),
    noOvernight: z.boolean(),
  })
  .partial();

const bodySchema = z.object({
  candidates: z.array(candidateSchema).min(1).max(500),
  weights: z.record(z.string(), z.number()).optional(),
  constraints: constraintsSchema.optional(),
});

export const POST = withRequest("flights/score", async (req) => {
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
          message: "Datos inválidos para scorear.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const defaults = resolveScoreDefaults();
  const weights = resolveWeights({ ...defaults.profile.weights, ...parsed.data.weights });
  const ranking = score(parsed.data.candidates as ScoreCandidate[], {
    weights,
    constraints: parsed.data.constraints,
  }, { premiumUplift: defaults.premiumUplift });

  return NextResponse.json(ranking);
});
