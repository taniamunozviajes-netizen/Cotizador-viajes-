/**
 * POST /api/ola/import — punto de entrada para inyectar resultados de OLA Mayorista
 * desde herramientas externas (ej. extensión de Chrome "Enviar a cotización" sobre
 * la sesión del vendedor o scripts manuales), aplicando el mismo markup fijo en USD,
 * normalización FX y procedencia que el sidecar.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig, olaConfig } from "@/lib/config";
import { annotateResult } from "@/lib/flights/annotate";
import { mapOlaFlightItems } from "@/lib/flights/providers/ola";
import type { CabinClass, FlightSearchParams } from "@/lib/flights/types";
import { dedupeHotelRates } from "@/lib/hotels/aggregate";
import { mapOlaHotelItems } from "@/lib/hotels/providers/ola";
import type { HotelRate, HotelSearchParams } from "@/lib/hotels/types";
import { convertToUsd, getFxTable } from "@/lib/pricing/fx";
import { withRequest } from "@/lib/requestContext";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (YYYY-MM-DD)");

const hotelContextSchema = z.object({
  destination: z.string().trim().min(2),
  countryCode: z.string().trim().length(2).toUpperCase().default("US"),
  checkIn: isoDate,
  checkOut: isoDate,
  guests: z.number().int().min(1).max(12).default(2),
});

const flightContextSchema = z.object({
  origin: z.string().trim().length(3).toUpperCase(),
  destination: z.string().trim().length(3).toUpperCase(),
  departureDate: isoDate,
  returnDate: isoDate.optional(),
  adults: z.number().int().min(1).max(9).default(1),
  children: z.number().int().min(0).max(8).default(0),
  infantsInSeat: z.number().int().min(0).max(4).default(0),
  infantsOnLap: z.number().int().min(0).max(4).default(0),
  cabinClass: z
    .enum(["economy", "premium_economy", "business", "first"])
    .default("economy"),
});

const bodySchema = z.object({
  hotelSearch: hotelContextSchema.optional(),
  hotelsPayload: z.record(z.string(), z.unknown()).optional(),
  flightSearch: flightContextSchema.optional(),
  flightsPayload: z.record(z.string(), z.unknown()).optional(),
  markupFixedUsd: z.number().min(0).max(5000).optional(),
});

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

export const POST = withRequest("ola/import", async (req, rc) => {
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
          message: "Payload de importación OLA inválido.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const ola = olaConfig();
  const fixedUsd = parsed.data.markupFixedUsd ?? ola.markupFixedUsd;
  const fxTable = getFxTable();
  const now = Date.now();

  let hotels: HotelRate[] = [];
  if (parsed.data.hotelsPayload && parsed.data.hotelSearch) {
    const hs = parsed.data.hotelSearch;
    const hParams: HotelSearchParams = {
      destination: hs.destination,
      countryCode: hs.countryCode,
      checkIn: hs.checkIn,
      checkOut: hs.checkOut,
      guests: hs.guests,
      currency: agency.defaultCurrency,
      market: agency.defaultMarket,
    };
    const mapped = mapOlaHotelItems(parsed.data.hotelsPayload, hParams, fixedUsd, ola.portalUrl);
    hotels = dedupeHotelRates(annotateHotelsUsd(mapped));
  }

  let flights = [] as ReturnType<typeof mapOlaFlightItems>;
  if (parsed.data.flightsPayload && parsed.data.flightSearch) {
    const fs = parsed.data.flightSearch;
    const fParams: FlightSearchParams = {
      origin: fs.origin,
      destination: fs.destination,
      departureDate: fs.departureDate,
      returnDate: fs.returnDate,
      adults: fs.adults,
      children: fs.children,
      infantsInSeat: fs.infantsInSeat,
      infantsOnLap: fs.infantsOnLap,
      cabinClass: fs.cabinClass as CabinClass,
      market: agency.defaultMarket,
      currency: agency.defaultCurrency,
      requestId: rc.requestId,
    };
    flights = mapOlaFlightItems(parsed.data.flightsPayload, fParams, fixedUsd, ola.portalUrl).map(
      (f) => annotateResult(f, true, fxTable, now, fParams),
    );
  }

  return NextResponse.json({
    ok: true,
    markupFixedUsd: fixedUsd,
    hotels,
    flights,
    counts: { hotels: hotels.length, flights: flights.length },
  });
});
