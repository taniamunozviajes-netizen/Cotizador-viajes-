/**
 * POST /api/hotels — búsqueda de tarifas de hotel en el destino, con markup.
 * Devuelve net/gross/markup por separado para que el vendedor vea su ganancia.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { mapLiteApiError, toFriendlyError } from "@/lib/errors";
import { liteApiClient } from "@/lib/hotels/client";
import type { HotelSearchParams } from "@/lib/hotels/types";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (YYYY-MM-DD)");

const bodySchema = z.object({
  destination: z.string().trim().min(2),
  countryCode: z.string().trim().length(2).toUpperCase(),
  checkIn: isoDate,
  checkOut: isoDate,
  guests: z.number().int().min(1).max(12).default(2),
  markupPercent: z.number().min(0).max(100).optional(),
  currency: z.string().optional(),
  market: z.string().optional(),
});

export async function POST(req: Request) {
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
          message: "Datos de búsqueda inválidos. Revisá destino y fechas.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  if (parsed.data.checkOut <= parsed.data.checkIn) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "La fecha de check-out debe ser posterior al check-in.",
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params: HotelSearchParams = {
    destination: parsed.data.destination,
    countryCode: parsed.data.countryCode,
    checkIn: parsed.data.checkIn,
    checkOut: parsed.data.checkOut,
    guests: parsed.data.guests,
    markupPercent: parsed.data.markupPercent,
    currency: parsed.data.currency ?? agency.defaultCurrency,
    market: parsed.data.market ?? agency.defaultMarket,
  };

  try {
    const rates = await liteApiClient.searchRates(params);
    return NextResponse.json({ rates });
  } catch (err) {
    const friendly = toFriendlyError(err, mapLiteApiError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
