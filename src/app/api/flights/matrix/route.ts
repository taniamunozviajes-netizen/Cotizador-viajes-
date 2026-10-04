/**
 * POST /api/flights/matrix — matriz de precios IDA×VUELTA (grid 2-D).
 *
 * Cascada de fuentes elegidas por CAPACIDAD (`nativeMatrix`), para que la matriz
 * NUNCA vuelva vacía en silencio:
 *   1) gflights (sidecar `fli`) — Google Flights, matriz NATIVA (a veces walled).
 *   2) fan-out Ignav — loop pago reservable, GARANTIZA precios reales hoy.
 * LiteAPI queda FUERA de la matriz: declara `nativeMatrix:false` (el add-on de la
 * cuenta no está habilitado → `supportedNotEnabled.nativeMatrix:true`). Antes se
 * intentaba igual por id y devolvía 403 desperdiciado (P1.2); ahora se salta hasta
 * que su capability efectiva pase a `true`.
 * La respuesta incluye `source`. Todas las fuentes (incluido el fan-out Ignav)
 * pasan por el orquestador → sus fallos/latencia entran al semáforo (P4).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { ignavProvider } from "@/lib/flights/providers/ignav";
import { gflightsMatrix } from "@/lib/flights/providers/gflightsMatrix";
import { fanoutMatrix } from "@/lib/flights/matrixFanout";
import { buildEnvelope } from "@/lib/flights/envelope";
import { cached } from "@/lib/cache";
import { tryDateSource, type SourceAttempt } from "@/lib/flights/dateSearchOrchestrator";
import { cachedSearcher, hasPricesCells, runSourceCascade } from "@/lib/flights/dateSources";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
import type { FlightMatrixResult } from "@/lib/flights/matrix";
import {
  dateIssueMessage,
  flightSearchSchema,
  paramsFromInput,
  flightCacheKey,
  withDateChecks,
} from "@/lib/flights/request";
import { withRequest } from "@/lib/requestContext";

const bodySchema = withDateChecks(
  flightSearchSchema.extend({
    returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (YYYY-MM-DD)"),
    outFlex: z.number().int().min(0).max(5).default(3),
    retFlex: z.number().int().min(0).max(5).default(3),
  }),
  // La ventana es ± outFlex: con base pasada puede haber fechas de ida válidas.
  { windowDays: (d) => ((d.outFlex as number | undefined) ?? 0) + 1 },
);

/** Respuesta de matriz con el envelope uniforme (meta + estado por proveedor). */
function matrixJson(body: Record<string, unknown>, providerIds: string[]): NextResponse {
  return NextResponse.json({
    ...body,
    envelope: buildEnvelope("matrix", providerIds),
  });
}

/** Matriz vacía honesta (sin celdas) para el último recurso si Ignav no responde. */
function emptyMatrix(baseOutboundDate: string, baseReturnDate: string): FlightMatrixResult {
  return {
    outboundDates: [],
    returnDates: [],
    cells: [],
    cheapest: null,
    currency: null,
    baseOutboundDate,
    baseReturnDate,
    source: "ignav",
  };
}

export const POST = withRequest("flights/matrix", async (req) => {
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
            dateIssueMessage(parsed.error) ?? "Datos inválidos. La matriz necesita ida y vuelta.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = paramsFromInput(parsed.data, agency);
  const { outFlex, retFlex } = parsed.data;
  const refTtl = agency.cacheTtlMs * 3;

  // Selección por CAPACIDAD `nativeMatrix` (antes: strings + `.includes`). Hoy solo
  // gflights la tiene; LiteAPI queda afuera hasta habilitar el add-on.
  const providers = enabledFlightProviders();
  const canMatrix = (id: string) =>
    providers.some((p) => p.id === id && p.capabilities.nativeMatrix);

  try {
    const attempts: SourceAttempt<FlightMatrixResult>[] = [];

    // 1) gflights (sidecar `fli`), matriz nativa (a veces walled → cae a Ignav).
    if (canMatrix("gflights")) {
      attempts.push({
        id: "gflights",
        run: async () => ({
          ...(await cached(
            `gflights-matrix|${flightCacheKey(params)}|o${outFlex}r${retFlex}`,
            refTtl,
            () => gflightsMatrix(params, outFlex, retFlex),
          )),
          source: "gflights",
        }),
        hasData: hasPricesCells,
      });
    }

    // Ids involucrados (para el semáforo del envelope): las fuentes nativas + Ignav.
    const providerIds = [...attempts.map((a) => a.id), "ignav"];

    const result = await runSourceCascade(attempts);
    if (result) return matrixJson({ ...result }, providerIds);

    // 2) Fallback GARANTIZADO hoy: fan-out reservable (Ignav). Loop pago, capeado.
    //    Ahora TAMBIÉN por el orquestador → sus fallos/latencia entran al semáforo.
    const searcher = cachedSearcher(ignavProvider, agency.cacheTtlMs);
    const ignavResult = await tryDateSource({
      id: "ignav",
      bookable: true,
      run: async () => ({
        ...(await fanoutMatrix(searcher, params, outFlex, retFlex)),
        source: "ignav",
      }),
      hasData: hasPricesCells,
    });
    if (ignavResult) return matrixJson({ ...ignavResult }, providerIds);
    return matrixJson({ ...emptyMatrix(params.departureDate, parsed.data.returnDate) }, providerIds);
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
