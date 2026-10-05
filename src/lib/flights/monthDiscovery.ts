/**
 * monthDiscovery — pipeline "Mes × noches" reutilizable (extraído de la ruta).
 *
 * Barre una ventana de salida larga (el mes) × un rango de noches explícito y
 * devuelve la grilla salida×duración con precios. Cascada:
 *   1) NATIVO (referencia barata): sweep gflights (1 llamada/noche) → itamx (real,
 *      lento). Precios `estimated`.
 *   2) Verificación TOP-K vendible con la 1ª fuente reservable (Ignav): las K celdas
 *      más baratas pasan a `confirmed` (precio vendible + señal de vuelo real).
 *   3) Si el nativo no trae precios: fallback reservable capeado por cercanía.
 *
 * Lo usan tanto `POST /api/flights/discovery` (modo mes) como el research masivo
 * (`/api/quote/research`), que corre este pipeline por destino. Devuelve
 * `{ grid, source }` — sin acoplarse a NextResponse — para que ambos callers armen
 * su propia respuesta.
 */

import type { agencyConfig } from "@/lib/config";
import { getFxTable, convertToUsd } from "@/lib/pricing/fx";
import { tryDateSource } from "@/lib/flights/dateSearchOrchestrator";
import { cached } from "@/lib/cache";
import { gflightsDurationSweep } from "@/lib/flights/providers/gflightsMatrix";
import { itamxDurationSweep } from "@/lib/flights/providers/itamxCalendar";
import {
  applyVerification,
  assembleDiscoveryGrid,
  buildDepartureRange,
  buildNightsRangeExplicit,
  fillDiscoveryGridAxes,
  topKDepartureNights,
  type DiscoveryGrid,
  type DiscoveryPriceRow,
  type VerifiedCell,
} from "@/lib/flights/discovery";
import { flightQualityOf } from "@/lib/flights/cellQuality";
import { cachedSearcher, hasPricesGrid } from "@/lib/flights/dateSources";
import { shiftDate, type FlightSearcher } from "@/lib/flights/cheapest";
import { flightCacheKey } from "@/lib/flights/request";
import { isCallerAbort, raceAbort, throwIfAborted } from "@/lib/flights/searchContext";
import type { FlightProvider, FlightSearchParams, SearchContext } from "@/lib/flights/types";

/** Celdas a verificar como vendibles sobre el mapa de referencia (capa 2). */
export const MONTH_TOP_K = 8;

/**
 * Normaliza filas de fuentes que solo dan precio+moneda (sweeps nativos, matriz) a
 * USD (base del sistema) y les etiqueta la confiabilidad. Determinista (tabla FX).
 * Las filas del fan-out reservable ya traen `priceUsd`/`confidence` del FlightResult.
 */
export function withUsdRows(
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

/**
 * Verifica las K celdas más baratas del mapa de referencia con una fuente
 * reservable (Ignav): precio VENDIBLE real + señal de vuelo. Solo K búsquedas
 * (no barre el mes). Cachea cada una. Tolera celdas que fallan / sin vuelos.
 *
 * `onCell` (opcional, Fase 0 streaming) se invoca por cada celda a medida que su
 * verificación resuelve — así la UI puede "encender" celdas confirmadas de a una
 * en lugar de esperar a que las K terminen. El array devuelto es el mismo con o sin
 * callback (orden estable por índice de destino).
 */
export async function verifyTopK(
  searcher: FlightSearcher,
  grid: DiscoveryGrid,
  params: FlightSearchParams,
  sourceId: string,
  k: number,
  onCell?: (cell: VerifiedCell) => void,
  ctx?: SearchContext,
): Promise<VerifiedCell[]> {
  throwIfAborted(ctx?.signal);
  const targets = topKDepartureNights(grid, k);
  const out: VerifiedCell[] = new Array(targets.length);
  await Promise.all(
    targets.map(async (t, i) => {
      let cell: VerifiedCell;
      try {
        const res = await searcher.search(
          {
            ...params,
            departureDate: t.departureDate,
            returnDate: shiftDate(t.departureDate, t.nights),
          },
          ctx,
        );
        if (res.length === 0) {
          cell = { departureDate: t.departureDate, nights: t.nights, priceSellable: null, currency: null, source: sourceId };
        } else {
          const cheapest = res.reduce((min, r) => (r.price < min.price ? r : min));
          const q = flightQualityOf(cheapest);
          cell = {
            departureDate: t.departureDate,
            nights: t.nights,
            priceSellable: cheapest.price,
            priceUsdSellable: cheapest.priceUsd ?? null,
            currency: cheapest.currency,
            stops: q.stops,
            durationMinutes: q.durationMinutes,
            overnight: q.overnight,
            selfTransfer: q.selfTransfer,
            source: cheapest.provider || sourceId,
            verifiedAt: new Date().toISOString(),
          };
        }
      } catch (err) {
        // Cancelado: no es "sin vuelos"; no se emite la celda.
        if (isCallerAbort(err, ctx?.signal)) return;
        cell = { departureDate: t.departureDate, nights: t.nights, priceSellable: null, currency: null, source: sourceId };
      }
      out[i] = cell;
      onCell?.(cell);
    }),
  );
  throwIfAborted(ctx?.signal);
  return out;
}

/** Ejes del mes (ventana de salida + rango de noches explícito). */
export interface MonthAxes {
  startDate: string;
  windowDays: number;
  nightsMin: number;
  nightsMax: number;
  /**
   * Tope de búsquedas reservables del fallback (default DEFAULT_DISCOVERY_CAP=40).
   * El research lo baja a lo que presupuesta por movida: 40 llamadas tardan ~60 s y
   * la cota por movida (15 s) las descartaba todas → "0 combinaciones".
   */
  cap?: number;
  /**
   * Cota (ms) del fan-out reservable: la grilla se arma con las búsquedas que
   * llegaron a tiempo en vez de perderlas todas por la cota de la movida. Una
   * grilla parcial no se cachea entera; las búsquedas tardías igual terminan y
   * quedan en el cache por búsqueda para la próxima corrida.
   */
  deadlineMs?: number;
}

/**
 * Ganchos de progreso (Fase 0 streaming). Cuando se pasan, `runMonthDiscovery`
 * emite la grilla de REFERENCIA (estimated) apenas la tiene y luego cada celda
 * CONFIRMADA a medida que se verifica — para que la ruta los reenvíe por SSE.
 * Sin ganchos, el comportamiento es idéntico al de antes (una sola devolución).
 */
export interface DiscoveryProgress {
  onGrid?: (grid: DiscoveryGrid, source: string) => void;
  onCell?: (cell: VerifiedCell) => void;
}

/**
 * Corre el pipeline "Mes × noches" y devuelve la grilla + la fuente que la produjo.
 * Nativo-first (sweep barato) + verificación TOP-K vendible; fallback reservable
 * capeado si el nativo no trae precios. No arma respuesta HTTP (eso lo hace el caller).
 */
export async function runMonthDiscovery(
  params: FlightSearchParams,
  axes: MonthAxes,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  topK = MONTH_TOP_K,
  progress?: DiscoveryProgress,
  ctx?: SearchContext,
): Promise<{ grid: DiscoveryGrid; source: string }> {
  throwIfAborted(ctx?.signal);
  const startDate = axes.startDate;
  const windowDays = axes.windowDays;
  const nights = buildNightsRangeExplicit(axes.nightsMin, axes.nightsMax);
  const departureDates = buildDepartureRange(startDate, windowDays);
  const baseDeparture = departureDates[0] ?? startDate;
  const baseNights = nights[0];
  const nightsTag = `n${nights[0]}-${nights[nights.length - 1]}`;
  const refTtl = agency.cacheTtlMs * 3;

  // 1) NATIVO (referencia): gflights (rápido, a veces walled) → itamx (real, lento).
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
          () => itamxDurationSweep(params, startDate, windowDays, nights, ctx?.signal),
        ),
    });
  }

  for (const sweep of nativeSweeps) {
    // Al cancelar se deja de esperar el sweep (el de ITA además corta su request) y
    // la verificación paga de abajo no arranca.
    const rawRows = await raceAbort(
      tryDateSource({
        id: sweep.id,
        run: sweep.run,
        hasData: (rows) => rows.length > 0,
      }),
      ctx?.signal,
    );
    if (!rawRows) continue;
    const rows = withUsdRows(rawRows, "estimated");
    const grid = assembleDiscoveryGrid(baseDeparture, baseNights, departureDates, nights, rows);
    if (hasPricesGrid(grid)) {
      const reservable = providers.find((p) => p.capabilities.reservableSearch);
      if (reservable) {
        // Emite la grilla de referencia (estimated) ANTES de verificar: la UI la
        // pinta ya y luego "enciende" las celdas confirmadas de a una.
        progress?.onGrid?.(grid, sweep.id);
        const searcher = cachedSearcher(reservable, agency.cacheTtlMs);
        const verified = await verifyTopK(searcher, grid, params, reservable.id, topK, progress?.onCell, ctx);
        const merged = applyVerification(grid, verified);
        return { grid: merged, source: `${sweep.id}+${reservable.id}` };
      }
      progress?.onGrid?.(grid, sweep.id);
      return { grid, source: sweep.id };
    }
  }

  // 2) Fallback reservable (Ignav + LiteAPI), CAPEADO por cercanía al centro.
  throwIfAborted(ctx?.signal);
  const searchers = providers
    .filter((p) => p.capabilities.reservableSearch)
    .map((p) => cachedSearcher(p, agency.cacheTtlMs));
  const sourceIds = providers.filter((p) => p.capabilities.reservableSearch).map((p) => p.id);
  const fill = () =>
    fillDiscoveryGridAxes(searchers, params, departureDates, nights, baseDeparture, baseNights, axes.cap, axes.deadlineMs, ctx);
  const grid =
    axes.deadlineMs !== undefined
      ? await fill()
      : await cached(
          `discovery-month|${flightCacheKey(params)}|s${startDate}w${windowDays}${nightsTag}|${sourceIds.join(",")}|c${axes.cap ?? "d"}`,
          agency.cacheTtlMs,
          fill,
        );
  return { grid, source: sourceIds.join("+") || "ignav" };
}
