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

import { explorationSources, itamxConfig, type agencyConfig } from "@/lib/config";
import { resolveSalesCity } from "@/lib/flights/pos";
import { getFxTable, convertToUsd } from "@/lib/pricing/fx";
import { runDateSource, type SourceOutcome } from "@/lib/flights/dateSearchOrchestrator";
import { mapProviderError } from "@/lib/errors";
import { cached, cachedEntry, EMPTY_TTL_MS } from "@/lib/cache";
import { providersWith } from "@/lib/flights/providers/kit/module";
import { toFlightModule } from "@/lib/flights/providers/registry";
import {
  applyVerification,
  assembleDiscoveryGrid,
  buildDepartureRange,
  buildNightsRangeExplicit,
  fillDiscoveryGridAxes,
  topKDepartureNights,
  type DiscoveryGrid,
  type GridQuery,
  type GridSourceAttempt,
  type DiscoveryPriceRow,
  type VerifiedCell,
} from "@/lib/flights/discovery";
import { flightQualityOf } from "@/lib/flights/cellQuality";
import { cachedSearcher, hasPricesGrid } from "@/lib/flights/dateSources";
import { shiftDate, type FlightSearcher } from "@/lib/flights/cheapest";
import { flightCacheKey } from "@/lib/flights/request";
import { isCallerAbort, raceAbort, throwIfAborted } from "@/lib/flights/searchContext";
import type { FlightProvider, FlightSearchParams, SearchContext } from "@/lib/flights/types";

/** Id de la fuente de exploración "fan-out reservable al precio neto". */
export const NET_FANOUT_SOURCE = "ignav-net";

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

/** Resultado de un intento de fuente, en los términos que muestra la grilla. */
export function gridAttemptOf(o: SourceOutcome, cells?: number): GridSourceAttempt {
  if (o.status === "ok") return { id: o.id, status: "ok", ms: o.ms, cells };
  if (o.status === "empty") {
    return { id: o.id, status: "empty", ms: o.ms, message: "respondió sin precios para esta ventana" };
  }
  if (o.status === "skipped") {
    return { id: o.id, status: "skipped", ms: null, message: "en pausa un minuto tras fallas seguidas" };
  }
  const code = o.code ?? (o.status === "timeout" ? "timeout" : o.status === "rate_limited" ? "rate_limit" : "error");
  return { id: o.id, status: "failed", code, ms: o.ms, message: mapProviderError(o.id, code).message };
}

const pricedCells = (g: DiscoveryGrid): number => g.cells.filter((c) => c.price !== null).length;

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
  /**
   * Fuentes de exploración en orden de preferencia. Default: la configuración
   * (`explorationSources()`). Ver config.ts.
   */
  sources?: readonly string[];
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
/** Parámetros de la consulta, para mostrarlos junto a la grilla. */
export function gridQueryOf(params: FlightSearchParams, agency: ReturnType<typeof agencyConfig>): GridQuery {
  return {
    origin: params.origin,
    destination: params.destination,
    market: params.market,
    itaSalesCity: resolveSalesCity(itamxConfig().salesCity, params.market, agency.defaultMarket),
    currency: params.currency,
    adults: params.adults,
    children: params.children,
    infantsInSeat: params.infantsInSeat,
    infantsOnLap: params.infantsOnLap,
    cabinClass: params.cabinClass,
    maxStops: params.maxStops ?? null,
  };
}

export async function runMonthDiscovery(
  params: FlightSearchParams,
  axes: MonthAxes,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  topK = MONTH_TOP_K,
  progress?: DiscoveryProgress,
  ctx?: SearchContext,
): Promise<{ grid: DiscoveryGrid; source: string }> {
  // Toda grilla sale con los parámetros de su consulta (también la de progreso).
  const query = gridQueryOf(params, agency);
  const onGrid = progress?.onGrid;
  const out = await discoverMonth(
    params,
    axes,
    providers,
    agency,
    topK,
    progress && { ...progress, onGrid: onGrid && ((g, src) => onGrid({ ...g, query }, src)) },
    ctx,
  );
  return { grid: { ...out.grid, query }, source: out.source };
}

async function discoverMonth(
  params: FlightSearchParams,
  axes: MonthAxes,
  providers: FlightProvider[],
  agency: ReturnType<typeof agencyConfig>,
  topK: number,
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

  // EXPLORACIÓN: las fuentes configuradas, en orden. El motor no conoce proveedores
  // por nombre: pide "quién sabe armar la grilla" (`durationGrid`). "ignav-net" es
  // el fan-out reservable al precio neto. Si ninguna trae precios, queda el fan-out
  // reservable como último recurso (igual que antes).
  const order = axes.sources ?? explorationSources();
  const gridModules = providersWith(providers.map(toFlightModule), "durationGrid");
  const axesForOp = { startDate, windowDays, nights };
  // Punto de venta efectivo de ITA: parte de la clave de cache del barrido.
  const posTag = resolveSalesCity(itamxConfig().salesCity, params.market, agency.defaultMarket) ?? "-";
  const netBasis = order.includes(NET_FANOUT_SOURCE);

  type Step = { kind: "sweep"; id: string; run: () => Promise<DiscoveryPriceRow[]> } | { kind: "fanout" };
  const steps: Step[] = [];
  for (const id of order) {
    if (id === NET_FANOUT_SOURCE) {
      steps.push({ kind: "fanout" });
      continue;
    }
    const mod = gridModules.find((m) => m.id === id);
    if (!mod) continue; // fuente apagada o sin esa operación
    steps.push({
      kind: "sweep",
      id,
      run: () =>
        cached(`${id}-sweep|${flightCacheKey(params)}|s${startDate}w${windowDays}${nightsTag}|pos${posTag}`, refTtl, () =>
          mod.ops.durationGrid!(params, axesForOp, ctx),
        ),
    });
  }
  if (!steps.some((st) => st.kind === "fanout")) steps.push({ kind: "fanout" });

  const reservables = providers.filter((p) => p.capabilities.reservableSearch);
  const fanoutSource = reservables.map((p) => p.id).join("+") || "ignav";

  /** Fan-out reservable (Ignav + LiteAPI), CAPEADO por cercanía al centro. */
  const runFanout = async (): Promise<{ grid: DiscoveryGrid; source: string }> => {
    const searchers = reservables.map((p) => cachedSearcher(p, agency.cacheTtlMs));
    // Con "ignav-net" entre las fuentes, la grilla del fan-out es de EXPLORACIÓN:
    // base neta (sin margen) y el vendible de cada celda como dato aparte.
    const fill = () =>
      fillDiscoveryGridAxes(
        searchers,
        params,
        departureDates,
        nights,
        baseDeparture,
        baseNights,
        axes.cap,
        axes.deadlineMs,
        ctx,
        netBasis ? "net" : "sellable",
      );
    const grid =
      axes.deadlineMs !== undefined
        ? await fill()
        : await cachedEntry(
            `discovery-month|${flightCacheKey(params)}|s${startDate}w${windowDays}${nightsTag}|${fanoutSource}|c${axes.cap ?? "d"}|${netBasis ? "net" : "gross"}`,
            // Una grilla SIN precios (todas las búsquedas fallaron o no hay vuelos) se
            // guarda poco: antes quedaba fija 20 min y reintentar no servía de nada.
            async () => {
              const value = await fill();
              return {
                value,
                ttlMs: hasPricesGrid(value) ? agency.cacheTtlMs : Math.min(agency.cacheTtlMs, EMPTY_TTL_MS),
              };
            },
          );
    return { grid, source: netBasis ? `${fanoutSource}-net` : fanoutSource };
  };

  // Rastro de lo que respondió cada fuente: viaja con la grilla.
  const attempts: GridSourceAttempt[] = [];
  const done = (out: { grid: DiscoveryGrid; source: string }) => ({
    grid: { ...out.grid, attempts },
    source: out.source,
  });

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const isLast = i === steps.length - 1;
    throwIfAborted(ctx?.signal);

    if (step.kind === "fanout") {
      const out = await runFanout();
      const n = pricedCells(out.grid);
      attempts.push(
        n > 0
          ? { id: NET_FANOUT_SOURCE, status: "ok", cells: n }
          : { id: NET_FANOUT_SOURCE, status: "empty", message: "no devolvió precios para esta ventana" },
      );
      // El último recurso se devuelve aunque venga vacío (grilla honesta sin precios).
      if (isLast || hasPricesGrid(out.grid)) return done(out);
      continue;
    }

    // Al cancelar se deja de esperar el sweep (el de ITA además corta su request) y
    // la verificación paga de abajo no arranca.
    const { value: rawRows, outcome } = await raceAbort(
      runDateSource({
        id: step.id,
        run: step.run,
        hasData: (rows) => rows.length > 0,
      }),
      ctx?.signal,
    );
    if (!rawRows) {
      attempts.push(gridAttemptOf(outcome));
      continue;
    }
    const rows = withUsdRows(rawRows, "estimated");
    const grid: DiscoveryGrid = {
      ...assembleDiscoveryGrid(baseDeparture, baseNights, departureDates, nights, rows),
      attempts,
    };
    if (!hasPricesGrid(grid)) {
      attempts.push({ id: step.id, status: "empty", ms: outcome.ms, message: "sus precios caen fuera de esta ventana" });
      continue;
    }
    attempts.push(gridAttemptOf(outcome, pricedCells(grid)));

    const reservable = reservables[0];
    if (reservable) {
      // Emite la grilla de referencia (estimated) ANTES de verificar: la UI la
      // pinta ya y luego "enciende" las celdas confirmadas de a una.
      progress?.onGrid?.(grid, step.id);
      const searcher = cachedSearcher(reservable, agency.cacheTtlMs);
      const verified = await verifyTopK(searcher, grid, params, reservable.id, topK, progress?.onCell, ctx);
      const merged = applyVerification(grid, verified);
      return done({ grid: merged, source: `${step.id}+${reservable.id}` });
    }
    progress?.onGrid?.(grid, step.id);
    return done({ grid, source: step.id });
  }

  // Inalcanzable: siempre hay un paso "fanout" y el último paso devuelve.
  return done(await runFanout());
}
