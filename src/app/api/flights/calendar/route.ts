/**
 * POST /api/flights/calendar — calendario de precios de N días (default 30) con
 * Ignav. Loopea en paralelo y cachea cada día. Es una opción explícita en la UI
 * porque dispara N requests pagos a Ignav.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig, flightsProviders } from "@/lib/config";
import { cached } from "@/lib/cache";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { ignavProvider } from "@/lib/flights/providers/ignav";
import { liteApiFlightsProvider } from "@/lib/flights/providers/liteapi";
import { itamxCalendar } from "@/lib/flights/providers/itamxCalendar";
import { gflightsCalendar } from "@/lib/flights/providers/gflightsCalendar";
import { travelpayoutsCalendar } from "@/lib/flights/providers/travelpayouts";
import { findFlightCalendar } from "@/lib/flights/calendar";
import { type FlightSearcher } from "@/lib/flights/cheapest";
import {
  flightSearchSchema,
  paramsFromInput,
  flightCacheKey,
} from "@/lib/flights/request";
import type { FlightProvider, FlightSearchParams } from "@/lib/flights/types";

const bodySchema = flightSearchSchema.extend({
  days: z.number().int().min(7).max(60).default(30),
});

/** Envuelve un provider como searcher cacheado (clave = providerId + búsqueda). */
function cachedSearcher(provider: FlightProvider, ttlMs: number): FlightSearcher {
  return {
    search(params: FlightSearchParams) {
      return cached(`${provider.id}|${flightCacheKey(params)}`, ttlMs, () => provider.search(params));
    },
  };
}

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
          message: "Datos de búsqueda inválidos. Revisá origen, destino y fechas.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = paramsFromInput(parsed.data, agency);
  const days = parsed.data.days;

  const providers = flightsProviders();
  try {
    // Preferencia de fuentes para el calendario, por capacidad `priceCalendar`:
    //   1) gflights: 1 sola llamada al price-graph (gratis, segundos) ← ideal.
    //   2) LiteAPI:  loop reservable por día (funciona hoy, precio vendible).
    //   3) itamx:    precios ITA Matrix, loopea 1 búsqueda por día (LENTO).
    //   4) Ignav:    loop reservable (fallback preciso).
    // Cada fuente, si no trae ninguna fecha con precio o falla, cae a la siguiente.
    if (providers.includes("gflights")) {
      try {
        const result = await cached(
          `gflights-cal|${flightCacheKey(params)}|d${days}`,
          agency.cacheTtlMs * 3,
          () => gflightsCalendar(params, days),
        );
        if (result.days.some((d) => d.price !== null)) {
          return NextResponse.json({ ...result, source: "gflights" });
        }
      } catch {
        // fallback a la siguiente fuente
      }
    }

    if (providers.includes("liteapi")) {
      try {
        const searcher = cachedSearcher(liteApiFlightsProvider, agency.cacheTtlMs);
        const result = await cached(
          `liteapi-cal|${flightCacheKey(params)}|d${days}`,
          agency.cacheTtlMs,
          () => findFlightCalendar(searcher, params, days),
        );
        if (result.days.some((d) => d.price !== null)) {
          return NextResponse.json({ ...result, source: "liteapi" });
        }
      } catch {
        // fallback a la siguiente fuente
      }
    }

    if (providers.includes("itamx")) {
      try {
        const result = await cached(
          `itamx-cal|${flightCacheKey(params)}|d${days}`,
          agency.cacheTtlMs * 3,
          () => itamxCalendar(params, days),
        );
        // Si itamx no trajo ninguna fecha con precio, caemos a Ignav.
        if (result.days.some((d) => d.price !== null)) {
          return NextResponse.json({ ...result, source: "itamx" });
        }
      } catch {
        // fallback a Ignav abajo
      }
    }

    // Travelpayouts: "forma del mes" GRATIS y cacheada (no live) como penúltimo
    // recurso antes de gastar en el loop reservable de Ignav. Solo si hay token.
    if (providers.includes("travelpayouts")) {
      try {
        const result = await cached(
          `tp-cal|${flightCacheKey(params)}|d${days}`,
          agency.cacheTtlMs * 21, // ~7 días: el dato de Aviasales ya viene cacheado.
          () => travelpayoutsCalendar(params, days),
        );
        if (result.days.some((d) => d.price !== null)) {
          return NextResponse.json({ ...result, source: "travelpayouts" });
        }
      } catch {
        // fallback a Ignav abajo
      }
    }

    const client = cachedSearcher(ignavProvider, agency.cacheTtlMs);
    const result = await findFlightCalendar(client, params, days);
    return NextResponse.json({ ...result, source: "ignav" });
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
