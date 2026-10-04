/**
 * POST /api/flights/cheapest — loop de fecha más barata sobre un rango ±N días.
 * Reutiliza el cache por fecha (a través de un client envuelto).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { cached } from "@/lib/cache";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { ignavProvider } from "@/lib/flights/providers/ignav";
import { findCheapestDates, type FlightSearcher } from "@/lib/flights/cheapest";
import {
  dateIssueMessage,
  flightSearchSchema,
  withDateChecks,
  paramsFromInput,
  flightCacheKey,
} from "@/lib/flights/request";
import type { FlightSearchParams } from "@/lib/flights/types";
import { withRequest } from "@/lib/requestContext";

const bodySchema = withDateChecks(
  flightSearchSchema.extend({
    rangeDays: z.number().int().min(1).max(7).default(3),
  }),
  // El rango es ± alrededor de la fecha: con base de ayer todavía hay fechas válidas.
  { windowDays: (d) => ((d.rangeDays as number | undefined) ?? 0) + 1 },
);

/** Envuelve el client de Ignav para cachear cada búsqueda por fecha. */
function cachedClient(ttlMs: number): FlightSearcher {
  return {
    search(params: FlightSearchParams) {
      return cached(flightCacheKey(params), ttlMs, () => ignavProvider.search(params));
    },
  };
}

export const POST = withRequest("flights/cheapest", async (req) => {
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
          message:
            dateIssueMessage(parsed.error) ??
            "Datos de búsqueda inválidos. Revisá origen, destino y fechas.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = paramsFromInput(parsed.data, agency);

  try {
    const client = cachedClient(agency.cacheTtlMs);
    const result = await findCheapestDates(client, params, parsed.data.rangeDays);
    return NextResponse.json(result);
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
