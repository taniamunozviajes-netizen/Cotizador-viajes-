/**
 * POST /api/flights/compare-markets (Fase F5).
 *
 * Re-cotiza UN campeón en varios puntos de venta y devuelve la comparación en
 * USD. Acotado por diseño: 1 llamada por mercado, tope duro de MAX_MARKETS.
 *
 * Lo que devuelve distingue vendible de referencia — un precio que no se pudo
 * verificar en su mercado NO se vende.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { MAX_MARKETS, compareMarkets } from "@/lib/flights/compareMarkets";
import type { FlightResult } from "@/lib/flights/types";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({
  offer: z
    .object({
      id: z.string(),
      provider: z.string(),
      price: z.number(),
      currency: z.string(),
      outbound: z.any(),
      inbound: z.any().optional().nullable(),
    })
    .passthrough(),
  pax: z.object({
    adults: z.number().int().min(1),
    children: z.number().int().min(0).default(0),
    infantsInSeat: z.number().int().min(0).default(0),
    infantsOnLap: z.number().int().min(0).default(0),
  }),
  // ISO-2. El tope se aplica igual del lado del servicio.
  markets: z.array(z.string().length(2)).max(MAX_MARKETS).optional(),
  maxMarkets: z.number().int().min(1).max(MAX_MARKETS).optional(),
  requestId: z.string().optional(),
});

export const POST = withRequest("flights/compare-markets", async (req) => {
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
          message: "Parámetros de comparación inválidos.",
          details: parsed.error.format(),
        },
      },
      { status: 400 },
    );
  }

  try {
    const result = await compareMarkets({
      // Mismo criterio que /verify: el schema valida lo que el servicio usa y el
      // resto del FlightResult pasa por passthrough.
      offer: parsed.data.offer as unknown as FlightResult,
      pax: parsed.data.pax,
      markets: parsed.data.markets,
      maxMarkets: parsed.data.maxMarkets,
      requestId: parsed.data.requestId,
    });
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json(
      {
        error: {
          code: "compare_markets_failed",
          message: err instanceof Error ? err.message : "Error comparando mercados.",
        },
      },
      { status: 500 },
    );
  }
});
