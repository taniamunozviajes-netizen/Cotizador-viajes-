/**
 * POST /api/hotels — búsqueda de tarifas de hotel en el destino, con markup.
 * Devuelve net/gross/markup por separado para que el vendedor vea su ganancia.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { providerFriendlyError } from "@/lib/errors";
import { isCallerAbort } from "@/lib/flights/searchContext";
import { dedupeHotelRates, searchHotelsMulti } from "@/lib/hotels/aggregate";
import { enabledHotelProviders } from "@/lib/hotels/providers/registry";
import { getFxTable, convertToUsd } from "@/lib/pricing/fx";
import type { HotelRate, HotelSearchParams } from "@/lib/hotels/types";
import { withRequest } from "@/lib/requestContext";
import { sseResponse } from "@/lib/sse";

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

export const POST = withRequest("hotels", async (req, rc) => {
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

  const providers = enabledHotelProviders();
  const url = new URL(req.url);
  const stream = url.searchParams.get("stream") === "true";

  if (stream) {
    return sseResponse(rc.signal, async (send, signal) => {
      try {
        const res = await searchHotelsMulti(params, providers, {
          ctx: { signal, requestId: rc.requestId },
          onPartial: ({ provider, rates }) => {
            const annotated = dedupeHotelRates(annotateHotelsUsd(rates));
            send("partial", {
              provider,
              rates: annotated,
              totalProviders: providers.length,
            });
          },
        });
        const ratesUsd = dedupeHotelRates(annotateHotelsUsd(res.rates));
        send("result", {
          rates: ratesUsd,
          providersSucceeded: res.providersSucceeded,
          providersFailed: res.providersFailed,
        });
      } catch (err) {
        if (isCallerAbort(err, signal)) return;
        const friendly = providerFriendlyError(err, "liteapi-hotels");
        send("error", { error: friendly });
      }
    });
  }

  try {
    const res = await searchHotelsMulti(params, providers, {
      ctx: { signal: rc.signal, requestId: rc.requestId },
    });
    // Anotar priceUsd (base del sistema) sobre el precio de venta y re-unificar en USD.
    const ratesUsd = dedupeHotelRates(annotateHotelsUsd(res.rates));
    return NextResponse.json({
      rates: ratesUsd,
      providersSucceeded: res.providersSucceeded,
      providersFailed: res.providersFailed,
    });
  } catch (err) {
    const friendly = providerFriendlyError(err, "liteapi-hotels");
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
