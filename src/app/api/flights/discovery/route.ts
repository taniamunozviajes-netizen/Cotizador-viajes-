/**
 * POST /api/flights/discovery — grilla de DESCUBRIMIENTO salida × duración.
 *
 * Modelo real del negocio: "salgo alrededor de tal fecha y me quedo entre N y M
 * noches — dame la mejor combinación". Filas = fechas de salida (ventana ±depFlex),
 * columnas = noches (baseNights ± nightsFlex). Cada celda = round-trip más barato.
 *
 * Cascada por CAPACIDAD (Fase 3):
 *   1) Matriz NATIVA reproyectada a duración — proveedores con `nativeMatrix`
 *      (LiteAPI `searchFlightsMatrix`, gflights). 1 llamada, reproyectada:
 *      celda (ida,vuelta) → (salida, noches=vuelta−ida).
 *   2) Fan-out reservable MERGE — proveedores con `reservableSearch` (Ignav +
 *      LiteAPI): busca cada combinación en todos y toma el más barato por celda
 *      (calidad: mejor precio real). Garantiza grilla completa hoy.
 * La respuesta lleva `source`. Al elegir una celda se hace una búsqueda real.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig, explorationSources } from "@/lib/config";
import { buildEnvelope } from "@/lib/flights/envelope";
import { tryDateSource } from "@/lib/flights/dateSearchOrchestrator";
import { cached } from "@/lib/cache";
import { providerFriendlyError } from "@/lib/errors";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
import { liteApiMatrix } from "@/lib/flights/providers/liteApiMatrix";
import { gflightsMatrix } from "@/lib/flights/providers/gflightsMatrix";
import {
  assembleDiscoveryGrid,
  baseNightsOf,
  buildDepartureWindow,
  buildNightsRange,
  fillDiscoveryGrid,
  markGridOpportunities,
  matrixToDurationRows,
} from "@/lib/flights/discovery";
import type { FlightMatrixResult } from "@/lib/flights/matrix";
import { gridQueryOf, runMonthDiscovery, withUsdRows } from "@/lib/flights/monthDiscovery";
import { cachedSearcher, hasPricesGrid } from "@/lib/flights/dateSources";
import {
  dateIssueMessage,
  flightSearchSchema,
  paramsFromInput,
  flightCacheKey,
  withDateChecks,
} from "@/lib/flights/request";
import type { FlightProvider, FlightSearchParams, SearchContext } from "@/lib/flights/types";
import { isCallerAbort } from "@/lib/flights/searchContext";
import { sseResponse } from "@/lib/sse";
import { withRequest, type RequestContext } from "@/lib/requestContext";

const baseBodySchema = flightSearchSchema
  .extend({
    // Forma "Afinar" (vecindad ±flex): parte de un par ida/vuelta concreto.
    depFlex: z.number().int().min(0).max(5).default(3),
    nightsFlex: z.number().int().min(0).max(4).default(2),
    // Forma "Mes × noches" (estilo ITA): ventana de salida hacia adelante +
    // rango de noches EXPLÍCITO. Si viene windowDays + nightsMin/Max se usa ésta.
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    windowDays: z.number().int().min(1).max(60).optional(),
    nightsMin: z.number().int().min(1).max(60).optional(),
    nightsMax: z.number().int().min(1).max(60).optional(),
    // Copiloto: cuántas celdas verificar en Ignav (pago) y sin fan-out pago de respaldo.
    verifyTopK: z.number().int().min(0).max(8).optional(),
    referenceOnly: z.boolean().optional(),
    sources: z.array(z.string()).optional(),
  })
  .refine(
    (d) =>
      (d.windowDays != null && d.nightsMin != null && d.nightsMax != null) ||
      /^\d{4}-\d{2}-\d{2}$/.test(d.returnDate ?? ""),
    {
      message:
        "Modo mes: enviá windowDays + nightsMin/nightsMax. Modo afinar: enviá returnDate.",
    },
  );

// Modo mes: la ventana corre hacia adelante desde el inicio. Modo afinar: ± depFlex.
const bodySchema = withDateChecks(baseBodySchema, {
  windowDays: (d) =>
    (d.windowDays as number | undefined) ?? ((d.depFlex as number | undefined) ?? 0) + 1,
});

/** true si el body pide la forma "mes × noches". */
function isMonthMode(d: z.infer<typeof bodySchema>): boolean {
  return d.windowDays != null && d.nightsMin != null && d.nightsMax != null;
}

/** Respuesta de discovery con el envelope uniforme (meta + estado por proveedor). */
function discoveryJson(body: Record<string, unknown>, providers: FlightProvider[]): NextResponse {
  return NextResponse.json({
    ...body,
    envelope: buildEnvelope("discovery", providers.map((p) => p.id)),
  });
}

/** Fuentes de matriz nativa por id (cómo llamar a cada una). El QUÉ lo dice `capabilities`. */
const NATIVE_MATRIX: Record<string, (p: FlightSearchParams, flex: number) => Promise<FlightMatrixResult>> = {
  liteapi: (p, flex) => liteApiMatrix(p, flex),
  gflights: (p, flex) => gflightsMatrix(p, flex, flex),
};

/**
 * Forma "Mes × noches": delega en el pipeline reutilizable `runMonthDiscovery`
 * (nativo-first + verificación TOP-K vendible; fallback reservable capeado) y
 * envuelve la grilla en el envelope uniforme.
 */
async function monthDiscovery(
  data: z.infer<typeof bodySchema>,
  params: FlightSearchParams,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  ctx: SearchContext,
): Promise<NextResponse> {
  try {
    const { grid, source } = await runMonthDiscovery(
      params,
      {
        startDate: data.startDate ?? params.departureDate,
        windowDays: data.windowDays as number,
        nightsMin: data.nightsMin as number,
        nightsMax: data.nightsMax as number,
        ...(data.referenceOnly
          ? { referenceOnly: true, sources: data.sources ?? explorationSources().filter((s) => s !== "ignav-net") }
          : data.sources
            ? { sources: data.sources }
            : {}),
      },
      providers,
      agency,
      data.verifyTopK,
      undefined,
      ctx,
    );
    return discoveryJson({ ...markGridOpportunities(grid), source }, providers);
  } catch (err) {
    const friendly = providerFriendlyError(err, "ignav");
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}

/**
 * Forma "Mes × noches" en STREAMING (SSE). Reusa `runMonthDiscovery` con ganchos de
 * progreso: emite `event: grid` (grilla de referencia estimada), luego `event: cell`
 * por cada celda confirmada al verificar, y al final `event: result` con la grilla
 * final + envelope. Ante error, `event: error`. Mismo formato SSE que el research.
 */
function streamMonthDiscovery(
  data: z.infer<typeof bodySchema>,
  params: FlightSearchParams,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  rc: RequestContext,
): Response {
  const envelope = buildEnvelope("discovery", providers.map((p) => p.id));
  // `signal` se aborta si el cliente cancela o cierra la pestaña: el pipeline deja
  // de verificar celdas (pagas) que nadie va a leer.
  return sseResponse(rc.signal, async (send, signal) => {
    try {
      const { grid, source } = await runMonthDiscovery(
        params,
        {
          startDate: data.startDate ?? params.departureDate,
          windowDays: data.windowDays as number,
          nightsMin: data.nightsMin as number,
          nightsMax: data.nightsMax as number,
          ...(data.referenceOnly
          ? { referenceOnly: true, sources: data.sources ?? explorationSources().filter((s) => s !== "ignav-net") }
          : data.sources
            ? { sources: data.sources }
            : {}),
        },
        providers,
        agency,
        data.verifyTopK,
        {
          onGrid: (g, src) => send("grid", { ...g, source: src, envelope }),
          onCell: (cell) => send("cell", cell),
        },
        { signal, requestId: rc.requestId },
      );
      send("result", { ...markGridOpportunities(grid), source, envelope });
    } catch (err) {
      if (isCallerAbort(err, signal)) {
        rc.log.info("discovery.cancelled", { op: "month" });
        return;
      }
      send("error", { error: providerFriendlyError(err, "ignav") });
    }
  });
}

export const POST = withRequest("flights/discovery", async (req, rc) => {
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
            "Datos inválidos. El descubrimiento por duración necesita ida y vuelta.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = paramsFromInput(parsed.data, agency);
  const providers = enabledFlightProviders();
  const ctx: SearchContext = { signal: rc.signal, requestId: rc.requestId };

  // === Forma "Mes × noches" (estilo ITA): barre el mes con el motor nativo ===
  if (isMonthMode(parsed.data)) {
    // `?stream=true` → SSE progresivo: grilla estimada primero, celdas confirmadas
    // a medida que se verifican. Evita el spinner que timeoutea de la versión síncrona.
    const stream = new URL(req.url).searchParams.get("stream") === "true";
    if (stream) return streamMonthDiscovery(parsed.data, params, providers, agency, rc);
    return monthDiscovery(parsed.data, params, providers, agency, ctx);
  }

  const { depFlex, nightsFlex } = parsed.data;
  const baseDeparture = params.departureDate;
  const baseNights = baseNightsOf(params);
  const departureDates = buildDepartureWindow(baseDeparture, depFlex);
  const nightsOptions = buildNightsRange(baseNights, nightsFlex);

  try {
    // 1) Matriz NATIVA reproyectada a duración (capability nativeMatrix), en orden
    //    de preferencia. LiteAPI (reservable) antes que gflights (referencia).
    const nativeOrder = ["liteapi", "gflights"];
    const nativeCandidates = nativeOrder.filter((id) =>
      providers.some((p) => p.id === id && p.capabilities.nativeMatrix),
    );
    for (const id of nativeCandidates) {
      const flex = Math.min(3, Math.max(1, depFlex, nightsFlex));
      // Orquestador: breaker + métricas + timeout backstop (P4). null = circuito
      // abierto / matriz sin precios / falló (ej. LiteAPI 403, gflights walled) → siguiente.
      const matrix = await tryDateSource({
        id,
        run: () =>
          cached(`${id}-matrix|${flightCacheKey(params)}|f${flex}`, agency.cacheTtlMs * 3, () =>
            NATIVE_MATRIX[id](params, flex),
          ),
        hasData: (m) => m.cells.some((c) => c.price !== null),
      });
      if (!matrix) continue;
      const rows = withUsdRows(matrixToDurationRows(matrix), "estimated");
      const grid = assembleDiscoveryGrid(baseDeparture, baseNights, departureDates, nightsOptions, rows);
      if (hasPricesGrid(grid)) return discoveryJson({ ...grid, query: gridQueryOf(params, agency), source: id }, providers);
    }

    // 2) Fan-out reservable MERGE (capability reservableSearch): Ignav + LiteAPI.
    const searchers = providers
      .filter((p) => p.capabilities.reservableSearch)
      .map((p) => cachedSearcher(p, agency.cacheTtlMs));
    const sourceIds = providers.filter((p) => p.capabilities.reservableSearch).map((p) => p.id);

    const grid = await cached(
      `discovery|${flightCacheKey(params)}|w${depFlex}n${nightsFlex}|${sourceIds.join(",")}`,
      agency.cacheTtlMs,
      () => fillDiscoveryGrid(searchers, params, depFlex, nightsFlex, undefined, ctx),
    );
    return discoveryJson({ ...grid, query: gridQueryOf(params, agency), source: sourceIds.join("+") || "ignav" }, providers);
  } catch (err) {
    const friendly = providerFriendlyError(err, "ignav");
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
