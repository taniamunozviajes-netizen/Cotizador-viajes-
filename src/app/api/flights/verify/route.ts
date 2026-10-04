import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyFlightOffer } from "@/lib/flights/verify";
import type { FlightResult } from "@/lib/flights/types";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({
  offer: z.object({
    id: z.string(),
    provider: z.string(),
    price: z.number(),
    currency: z.string(),
    outbound: z.any(),
    inbound: z.any().optional().nullable(),
  }).passthrough(),
  pax: z.object({
    adults: z.number().int().min(1),
    children: z.number().int().min(0).default(0),
    infantsInSeat: z.number().int().min(0).default(0),
    infantsOnLap: z.number().int().min(0).default(0),
  }),
  market: z.string().optional(),
  requestId: z.string().optional(),
});

export const POST = withRequest("flights/verify", async (req) => {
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
          message: "Parámetros de verificación inválidos.",
          details: parsed.error.format(),
        },
      },
      { status: 400 },
    );
  }

  try {
    const outcome = await verifyFlightOffer({
      // El schema valida lo que verify necesita; el resto del FlightResult pasa
      // por passthrough (bookable/ignavId/bookingUrl no participan del re-pricing).
      offer: parsed.data.offer as unknown as FlightResult,
      pax: parsed.data.pax,
      market: parsed.data.market,
      requestId: parsed.data.requestId,
    });
    return NextResponse.json({ outcome });
  } catch (err) {
    return NextResponse.json(
      {
        error: {
          code: "verify_failed",
          message: err instanceof Error ? err.message : "Error verificando la oferta.",
        },
      },
      { status: 500 },
    );
  }
});
