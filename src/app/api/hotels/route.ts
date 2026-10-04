/**
 * POST /api/hotels — búsqueda de tarifas de hotel en el destino, con markup.
 * Devuelve net/gross/markup por separado para que el vendedor vea su ganancia.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { mapLiteApiError, toFriendlyError } from "@/lib/errors";
import { liteApiClient } from "@/lib/hotels/client";
import { getFxTable, convertToUsd } from "@/lib/pricing/fx";
import type { HotelRate, HotelSearchParams } from "@/lib/hotels/types";
import { withRequest } from "@/lib/requestContext";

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

/** Anota `priceUsd` + traza FX sobre cada tarifa (usa el precio de venta gross). */
function annotateHotelsUsd(rates: HotelRate[]): HotelRate[] {
  const table = getFxTable();
  const now = Date.now();
  return rates.map((r) => {
    const fx = convertToUsd(table, r.price.gross, r.price.currency, now);
    return {
      ...r,
      priceUsd: fx.amountUsd,
      fxRate: fx.rate,
      fxAsOf: fx.asOf,
      fxStale: fx.stale,
    };
  });
}

export const POST = withRequest("hotels", async (req) => {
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
    // Anotar priceUsd (base del sistema) sobre el precio de venta. Se hace acá,
    // en el server, donde vive la tabla FX; el cliente arma paquetes en USD sin ella.
    const ratesUsd = annotateHotelsUsd(rates);
    return NextResponse.json({ rates: ratesUsd });
  } catch (err) {
    const friendly = toFriendlyError(err, mapLiteApiError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
