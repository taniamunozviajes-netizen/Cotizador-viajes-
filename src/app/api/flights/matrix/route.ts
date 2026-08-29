/**
 * POST /api/flights/matrix — matriz de precios IDA×VUELTA (grid 2-D).
 *
 * Cascada de fuentes (cae a la siguiente si la anterior no trae precios o falla),
 * para que la matriz NUNCA vuelva vacía en silencio:
 *   1) LiteAPI `searchFlightsMatrix` — matrix NATIVO reservable + margen (requiere
 *      "matrix enablement" en la cuenta; si no, 403 → siguiente).
 *   2) gflights (sidecar `fli`) — Google Flights, referencia (a veces walled).
 *   3) fan-out Ignav — loop pago reservable, GARANTIZA precios reales hoy.
 * La respuesta incluye `source` para que la UI avise de dónde salen los precios.
 * Al elegir una celda se hace una búsqueda normal de esas fechas (cotización real).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig, flightsProviders } from "@/lib/config";
import { cached } from "@/lib/cache";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { ignavProvider } from "@/lib/flights/providers/ignav";
import { gflightsMatrix } from "@/lib/flights/providers/gflightsMatrix";
import { liteApiMatrix } from "@/lib/flights/providers/liteApiMatrix";
import { fanoutMatrix } from "@/lib/flights/matrixFanout";
import type { FlightMatrixResult } from "@/lib/flights/matrix";
import type { FlightSearcher } from "@/lib/flights/cheapest";
import { flightSearchSchema, paramsFromInput, flightCacheKey } from "@/lib/flights/request";
import type { FlightSearchParams } from "@/lib/flights/types";

const bodySchema = flightSearchSchema.extend({
  returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (YYYY-MM-DD)"),
  outFlex: z.number().int().min(0).max(5).default(3),
  retFlex: z.number().int().min(0).max(5).default(3),
});

/** Envuelve el client de Ignav para cachear cada búsqueda del fan-out. */
function cachedIgnavSearcher(ttlMs: number): FlightSearcher {
  return {
    search(params: FlightSearchParams) {
      return cached(flightCacheKey(params), ttlMs, () => ignavProvider.search(params));
    },
  };
}

/** true si la grilla tiene al menos una celda con precio. */
function hasPrices(m: FlightMatrixResult): boolean {
  return m.cells.some((c) => c.price !== null);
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
          message: "Datos inválidos. La matriz necesita ida y vuelta.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = paramsFromInput(parsed.data, agency);
  const { outFlex, retFlex } = parsed.data;
  const providers = flightsProviders();
  const refTtl = agency.cacheTtlMs * 3;

  try {
    // 1) LiteAPI matrix NATIVO (reservable, filtrable). LiteAPI usa una ventana
    //    simétrica (flexDays 1–3): tomamos el mayor de los dos flex, capeado a 3.
    if (providers.includes("liteapi")) {
      try {
        const flex = Math.min(3, Math.max(1, outFlex, retFlex));
        const result = await cached(
          `liteapi-matrix|${flightCacheKey(params)}|f${flex}`,
          refTtl,
          () => liteApiMatrix(params, flex),
        );
        if (hasPrices(result)) return NextResponse.json({ ...result, source: "liteapi" });
      } catch {
        // fuente no disponible (ej. 403 sin matrix enablement) → siguiente
      }
    }

    // 2) gflights (sidecar `fli`), si respondió con precios (a veces walled).
    if (providers.includes("gflights")) {
      try {
        const result = await cached(
          `gflights-matrix|${flightCacheKey(params)}|o${outFlex}r${retFlex}`,
          refTtl,
          () => gflightsMatrix(params, outFlex, retFlex),
        );
        if (hasPrices(result)) return NextResponse.json({ ...result, source: "gflights" });
      } catch {
        // sidecar caído/walled → fallback Ignav abajo
      }
    }

    // 3) Fallback GARANTIZADO hoy: fan-out reservable (Ignav). Loop pago, capeado.
    const searcher = cachedIgnavSearcher(agency.cacheTtlMs);
    const result = await fanoutMatrix(searcher, params, outFlex, retFlex);
    return NextResponse.json({ ...result, source: "ignav" });
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
