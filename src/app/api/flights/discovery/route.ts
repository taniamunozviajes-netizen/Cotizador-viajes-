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
import { agencyConfig } from "@/lib/config";
import { getFxTable, convertToUsd } from "@/lib/pricing/fx";
import { buildEnvelope } from "@/lib/flights/envelope";
import { tryDateSource } from "@/lib/flights/dateSearchOrchestrator";
import { cached } from "@/lib/cache";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
import { liteApiMatrix } from "@/lib/flights/providers/liteApiMatrix";
import { gflightsMatrix, gflightsDurationSweep } from "@/lib/flights/providers/gflightsMatrix";
import { itamxDurationSweep } from "@/lib/flights/providers/itamxCalendar";
import type { DiscoveryPriceRow } from "@/lib/flights/discovery";
import type { FlightMatrixResult } from "@/lib/flights/matrix";
import {
  applyVerification,
  assembleDiscoveryGrid,
  baseNightsOf,
  buildDepartureRange,
  buildDepartureWindow,
  buildNightsRange,
  buildNightsRangeExplicit,
  fillDiscoveryGrid,
  fillDiscoveryGridAxes,
  matrixToDurationRows,
  topKDepartureNights,
  type DiscoveryGrid,
  type VerifiedCell,
} from "@/lib/flights/discovery";
import { flightQualityOf } from "@/lib/flights/score";
import { shiftDate, type FlightSearcher } from "@/lib/flights/cheapest";
import { flightSearchSchema, paramsFromInput, flightCacheKey } from "@/lib/flights/request";
import type { FlightProvider, FlightSearchParams } from "@/lib/flights/types";

const bodySchema = flightSearchSchema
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

/** true si el body pide la forma "mes × noches". */
function isMonthMode(d: z.infer<typeof bodySchema>): boolean {
  return d.windowDays != null && d.nightsMin != null && d.nightsMax != null;
}

/** Envuelve un provider como searcher cacheado (clave = providerId + búsqueda). */
function cachedSearcher(provider: FlightProvider, ttlMs: number): FlightSearcher {
  return {
    search(params: FlightSearchParams) {
      return cached(`${provider.id}|${flightCacheKey(params)}`, ttlMs, () => provider.search(params));
    },
  };
}

/** true si la grilla tiene al menos una celda con precio. */
function hasPrices(g: DiscoveryGrid): boolean {
  return g.cells.some((c) => c.price !== null);
}

/** Respuesta de discovery con el envelope uniforme (meta + estado por proveedor). */
function discoveryJson(body: Record<string, unknown>, providers: FlightProvider[]): NextResponse {
  return NextResponse.json({
    ...body,
    envelope: buildEnvelope("discovery", providers.map((p) => p.id)),
  });
}

/**
 * Normaliza filas de fuentes que solo dan precio+moneda (sweeps nativos, matriz) a
 * USD (base del sistema) y les etiqueta la confiabilidad. Determinista (tabla FX).
 * Las filas del fan-out reservable ya traen `priceUsd`/`confidence` del FlightResult.
 */
function withUsdRows(
  rows: DiscoveryPriceRow[],
  confidence: "estimated" | "confirmed",
): DiscoveryPriceRow[] {
  const table = getFxTable();
  const now = Date.now();
  return rows.map((r) => {
    const fx = convertToUsd(table, r.price, r.currency ?? "USD", now);
    return { ...r, priceUsd: fx.amountUsd, confidence: r.confidence ?? confidence };
  });
}

/** Fuentes de matriz nativa por id (cómo llamar a cada una). El QUÉ lo dice `capabilities`. */
const NATIVE_MATRIX: Record<string, (p: FlightSearchParams, flex: number) => Promise<FlightMatrixResult>> = {
  liteapi: (p, flex) => liteApiMatrix(p, flex),
  gflights: (p, flex) => gflightsMatrix(p, flex, flex),
};

/** Celdas a verificar como vendibles sobre el mapa de referencia (capa 2). */
const MONTH_TOP_K = 8;

/**
 * Verifica las K celdas más baratas del mapa de referencia con una fuente
 * reservable (Ignav): precio VENDIBLE real + señal de vuelo. Solo K búsquedas
 * (no barre el mes). Cachea cada una. Tolera celdas que fallan / sin vuelos.
 */
async function verifyTopK(
  searcher: FlightSearcher,
  grid: DiscoveryGrid,
  params: FlightSearchParams,
  sourceId: string,
  k: number,
): Promise<VerifiedCell[]> {
  const targets = topKDepartureNights(grid, k);
  const settled = await Promise.allSettled(
    targets.map((t) =>
      searcher.search({
        ...params,
        departureDate: t.departureDate,
        returnDate: shiftDate(t.departureDate, t.nights),
      }),
    ),
  );
  const out: VerifiedCell[] = [];
  settled.forEach((outcome, i) => {
    const { departureDate, nights } = targets[i];
    if (outcome.status !== "fulfilled" || outcome.value.length === 0) {
      // Se buscó y no hubo vuelos vendibles → celda "empty".
      out.push({ departureDate, nights, priceSellable: null, currency: null, source: sourceId });
      return;
    }
    const cheapest = outcome.value.reduce((min, r) => (r.price < min.price ? r : min));
    const q = flightQualityOf(cheapest);
    out.push({
      departureDate,
      nights,
      priceSellable: cheapest.price,
      priceUsdSellable: cheapest.priceUsd ?? null,
      currency: cheapest.currency,
      stops: q.stops,
      durationMinutes: q.durationMinutes,
      overnight: q.overnight,
      selfTransfer: q.selfTransfer,
      source: cheapest.provider || sourceId,
    });
  });
  return out;
}

/**
 * Forma "Mes × noches": barre una ventana de salida larga (el mes) × un rango de
 * noches explícito. Nativo-first (sweep gflights, ~1 llamada por noche → mes
 * entero barato) + verificación TOP-K vendible (Ignav) sobre las más baratas;
 * si el nativo no trae precios, fallback reservable capeado por cercanía.
 */
async function monthDiscovery(
  data: z.infer<typeof bodySchema>,
  params: FlightSearchParams,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
): Promise<NextResponse> {
  const startDate = data.startDate ?? params.departureDate;
  const windowDays = data.windowDays as number;
  const nights = buildNightsRangeExplicit(data.nightsMin as number, data.nightsMax as number);
  const departureDates = buildDepartureRange(startDate, windowDays);
  const baseDeparture = departureDates[0] ?? startDate;
  const baseNights = nights[0];
  const nightsTag = `n${nights[0]}-${nights[nights.length - 1]}`;
  const refTtl = agency.cacheTtlMs * 3;

  try {
    // 1) NATIVO (referencia, barato-ish): barre el mes con la 1ª fuente que
    //    responda. gflights (price-graph, 1 llamada/noche, rápido pero a veces
    //    walled) → itamx (ITA Matrix, 1 /calendar por noche, lento pero real).
    const nativeSweeps: Array<{ id: string; run: () => Promise<DiscoveryPriceRow[]> }> = [];
    if (providers.some((p) => p.id === "gflights" && p.capabilities.nativeMatrix)) {
      nativeSweeps.push({
        id: "gflights",
        run: () =>
          cached(
            `gflights-sweep|${flightCacheKey(params)}|s${startDate}w${windowDays}${nightsTag}`,
            refTtl,
            () => gflightsDurationSweep(params, startDate, windowDays, nights),
          ),
      });
    }
    if (providers.some((p) => p.id === "itamx")) {
      nativeSweeps.push({
        id: "itamx",
        run: () =>
          cached(
            `itamx-sweep|${flightCacheKey(params)}|s${startDate}w${windowDays}${nightsTag}`,
            refTtl,
            () => itamxDurationSweep(params, startDate, windowDays, nights),
          ),
      });
    }

    for (const sweep of nativeSweeps) {
      // Orquestador: breaker + métricas + timeout backstop (P4). null = circuito
      // abierto / sin filas / falló → probar la siguiente fuente nativa.
      const rawRows = await tryDateSource({
        id: sweep.id,
        run: sweep.run,
        hasData: (rows) => rows.length > 0,
      });
      if (!rawRows) continue;
      const rows = withUsdRows(rawRows, "estimated");
      const grid = assembleDiscoveryGrid(baseDeparture, baseNights, departureDates, nights, rows);
      if (hasPrices(grid)) {
        // Capa 2: verificar top-K vendible con la 1ª fuente reservable (Ignav).
        const reservable = providers.find((p) => p.capabilities.reservableSearch);
        if (reservable) {
          const searcher = cachedSearcher(reservable, agency.cacheTtlMs);
          const verified = await verifyTopK(searcher, grid, params, reservable.id, MONTH_TOP_K);
          const merged = applyVerification(grid, verified);
          return discoveryJson({ ...merged, source: `${sweep.id}+${reservable.id}` }, providers);
        }
        return discoveryJson({ ...grid, source: sweep.id }, providers);
      }
    }

    // 2) Fallback reservable (Ignav + LiteAPI), CAPEADO por cercanía al centro
    //    (barrer el mes entero con Ignav sería caro; el top-K real llega en Fase 3).
    const searchers = providers
      .filter((p) => p.capabilities.reservableSearch)
      .map((p) => cachedSearcher(p, agency.cacheTtlMs));
    const sourceIds = providers.filter((p) => p.capabilities.reservableSearch).map((p) => p.id);
    const grid = await cached(
      `discovery-month|${flightCacheKey(params)}|s${startDate}w${windowDays}${nightsTag}|${sourceIds.join(",")}`,
      agency.cacheTtlMs,
      () => fillDiscoveryGridAxes(searchers, params, departureDates, nights, baseDeparture, baseNights),
    );
    return discoveryJson({ ...grid, source: sourceIds.join("+") || "ignav" }, providers);
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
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
          message: "Datos inválidos. El descubrimiento por duración necesita ida y vuelta.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = paramsFromInput(parsed.data, agency);
  const providers = enabledFlightProviders();

  // === Forma "Mes × noches" (estilo ITA): barre el mes con el motor nativo ===
  if (isMonthMode(parsed.data)) {
    return monthDiscovery(parsed.data, params, providers, agency);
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
      if (hasPrices(grid)) return discoveryJson({ ...grid, source: id }, providers);
    }

    // 2) Fan-out reservable MERGE (capability reservableSearch): Ignav + LiteAPI.
    const searchers = providers
      .filter((p) => p.capabilities.reservableSearch)
      .map((p) => cachedSearcher(p, agency.cacheTtlMs));
    const sourceIds = providers.filter((p) => p.capabilities.reservableSearch).map((p) => p.id);

    const grid = await cached(
      `discovery|${flightCacheKey(params)}|w${depFlex}n${nightsFlex}|${sourceIds.join(",")}`,
      agency.cacheTtlMs,
      () => fillDiscoveryGrid(searchers, params, depFlex, nightsFlex),
    );
    return discoveryJson({ ...grid, source: sourceIds.join("+") || "ignav" }, providers);
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
