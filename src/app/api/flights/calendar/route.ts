/**
 * POST /api/flights/calendar — calendario de precios de N días (default 30).
 *
 * Cascada de fuentes elegidas por CAPACIDAD (`priceCalendar`), en orden de
 * preferencia (gflights → liteapi → itamx → travelpayouts → ignav). Cada intento
 * pasa por el orquestador (`tryDateSource`: breaker + métricas + timeout backstop):
 * si no trae ninguna fecha con precio o falla, cae a la siguiente y el fallo queda
 * en el semáforo. Ignav es el garante final y ahora TAMBIÉN pasa por el orquestador
 * (antes se llamaba crudo y sus fallos no entraban a las métricas — P1.2/P4).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { cached } from "@/lib/cache";
import { providerFriendlyError } from "@/lib/errors";
import { ignavProvider } from "@/lib/flights/providers/ignav";
import { liteApiFlightsProvider } from "@/lib/flights/providers/liteapi";
import { itamxCalendar } from "@/lib/flights/providers/itamxCalendar";
import { gflightsCalendar } from "@/lib/flights/providers/gflightsCalendar";
import { travelpayoutsCalendar } from "@/lib/flights/providers/travelpayouts";
import { findFlightCalendar, buildForwardDates, mergeCalendars, type CalendarAttempt, type FlightCalendarResult } from "@/lib/flights/calendar";
import { convertToUsd, getFxTable } from "@/lib/pricing/fx";
import { buildEnvelope } from "@/lib/flights/envelope";
import { runDateSource, tryDateSource, type SourceAttempt } from "@/lib/flights/dateSearchOrchestrator";
import { cachedSearcher, hasPricesDays, runSourceCascade } from "@/lib/flights/dateSources";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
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
    days: z.number().int().min(7).max(60).default(30),
    /**
     * Solo fuentes de REFERENCIA (lo usa el copiloto): las pedidas corren EN PARALELO y
     * se unen por día; nunca cae al loop pago de Ignav ni a LiteAPI.
     */
    referenceOnly: z.boolean().optional(),
    sources: z.array(z.enum(["gflights", "itamx", "travelpayouts"])).min(1).max(3).optional(),
  }),
  { windowDays: (d) => d.days as number | undefined },
);

/** Respuesta de calendario con el envelope uniforme (meta + estado por proveedor). */
function calendarJson(body: Record<string, unknown>, providerIds: string[]): NextResponse {
  return NextResponse.json({
    ...body,
    envelope: buildEnvelope("calendar", providerIds),
  });
}

/** Calendario vacío honesto (fechas grises, sin precios) para el último recurso. */
function emptyCalendar(baseDate: string, days: number): FlightCalendarResult {
  return {
    days: buildForwardDates(baseDate, days).map((date, offset) => ({
      date,
      offset,
      price: null,
      currency: null,
      result: null,
      empty: true,
    })),
    cheapestDate: null,
    cheapestPrice: null,
    currency: null,
    baseDate,
    source: "ignav",
  };
}

export const POST = withRequest("flights/calendar", async (req) => {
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
  const days = parsed.data.days;
  const refTtl = agency.cacheTtlMs * 3;

  // Selección por CAPACIDAD `priceCalendar` (antes: strings + `.includes`). Las
  // fuentes con esa capacidad participan de la cascada; searchapi/apify quedan
  // correctamente afuera (priceCalendar:false).
  const providers = enabledFlightProviders();
  const canCalendar = (id: string) =>
    providers.some((p) => p.id === id && p.capabilities.priceCalendar);

  if (parsed.data.referenceOnly) {
    const requested = parsed.data.sources ?? ["gflights", "itamx", "travelpayouts"];
    const wanted = requested.filter(canCalendar);
    const run = (id: "gflights" | "itamx" | "travelpayouts") =>
      id === "travelpayouts"
        ? cached(`tp-cal|${flightCacheKey(params)}|d${days}`, agency.cacheTtlMs * 21, () => travelpayoutsCalendar(params, days)) :
      id === "gflights"
        ? cached(`gflights-cal|${flightCacheKey(params)}|d${days}`, refTtl, () => gflightsCalendar(params, days))
        : cached(`itamx-cal|${flightCacheKey(params)}|d${days}`, refTtl, () => itamxCalendar(params, days));
    const settled = await Promise.all(
      wanted.map(async (id) => {
        const { value, outcome } = await runDateSource({ id, run: () => run(id), hasData: hasPricesDays });
        return { id, cal: value, outcome };
      }),
    );
    const table = getFxTable();
    const now = Date.now();
    const merged = mergeCalendars(
      settled.flatMap((x) => (x.cal ? [{ id: x.id, cal: x.cal }] : [])),
      params.departureDate,
      days,
      (price, currency) => convertToUsd(table, price, currency ?? "USD", now).amountUsd,
    );
    const off: CalendarAttempt[] = requested
      .filter((id) => !wanted.includes(id))
      .map((id) => ({ id, status: "skipped", ms: null, message: "apagada en la configuración" }));
    const attempts: CalendarAttempt[] = [...off, ...settled.map(({ id, cal, outcome }) => ({
      id,
      status: outcome.status === "rate_limited" || outcome.status === "error" ? "failed" : outcome.status,
      ms: outcome.ms,
      ...(cal ? { days: cal.days.filter((d) => d.price !== null).length } : {}),
      ...(outcome.error ? { message: outcome.error.slice(0, 160) } : {}),
    }) as CalendarAttempt)];
    return calendarJson({ ...merged, attempts }, wanted);
  }

  try {
    // Cada fuente tiene su forma de llamar (price-graph, loop reservable, sweep…),
    // así que se arman intentos explícitos en orden de preferencia; el `run` de
    // cada uno etiqueta la `source` sobre el resultado.
    const attempts: SourceAttempt<FlightCalendarResult>[] = [];

    // 1) gflights: 1 sola llamada al price-graph (gratis, segundos) ← ideal.
    if (canCalendar("gflights")) {
      attempts.push({
        id: "gflights",
        run: async () => ({
          ...(await cached(`gflights-cal|${flightCacheKey(params)}|d${days}`, refTtl, () =>
            gflightsCalendar(params, days),
          )),
          source: "gflights",
        }),
        hasData: hasPricesDays,
      });
    }

    // 2) LiteAPI: loop reservable por día (precio vendible).
    if (canCalendar("liteapi")) {
      const searcher = cachedSearcher(liteApiFlightsProvider, agency.cacheTtlMs);
      attempts.push({
        id: "liteapi",
        bookable: true,
        run: async () => ({
          ...(await cached(`liteapi-cal|${flightCacheKey(params)}|d${days}`, agency.cacheTtlMs, () =>
            findFlightCalendar(searcher, params, days),
          )),
          source: "liteapi",
        }),
        hasData: hasPricesDays,
      });
    }

    // 3) itamx: precios ITA Matrix, 1 búsqueda por día (LENTO).
    if (canCalendar("itamx")) {
      attempts.push({
        id: "itamx",
        run: async () => ({
          ...(await cached(`itamx-cal|${flightCacheKey(params)}|d${days}`, refTtl, () =>
            itamxCalendar(params, days),
          )),
          source: "itamx",
        }),
        hasData: hasPricesDays,
      });
    }

    // 4) Travelpayouts: "forma del mes" GRATIS y cacheada (no live) como penúltimo
    //    recurso antes de gastar en el loop de Ignav. NO es un FlightProvider del
    //    registry (no tiene `capabilities`); se sigue gateando por string como
    //    excepción documentada. Solo si hay token configurado.
    if (canCalendar("travelpayouts")) {
      attempts.push({
        id: "travelpayouts",
        run: async () => ({
          ...(await cached(`tp-cal|${flightCacheKey(params)}|d${days}`, agency.cacheTtlMs * 21, () =>
            travelpayoutsCalendar(params, days),
          )),
          source: "travelpayouts",
        }),
        hasData: hasPricesDays,
      });
    }

    // Ids involucrados (para el semáforo del envelope): las fuentes de la cascada + Ignav.
    const providerIds = [...attempts.map((a) => a.id), "ignav"];

    const result = await runSourceCascade(attempts);
    if (result) return calendarJson({ ...result }, providerIds);

    // Último recurso: Ignav (loop reservable, garante). Ahora TAMBIÉN por el
    // orquestador → sus fallos/latencia entran al semáforo. Si devuelve null
    // (raro: Ignav es el garante), grilla vacía honesta en vez de tirar.
    const client = cachedSearcher(ignavProvider, agency.cacheTtlMs);
    const ignavResult = await tryDateSource({
      id: "ignav",
      bookable: true,
      run: async () => ({
        ...(await findFlightCalendar(client, params, days)),
        source: "ignav",
      }),
      hasData: hasPricesDays,
    });
    if (ignavResult) return calendarJson({ ...ignavResult }, providerIds);
    return calendarJson({ ...emptyCalendar(params.departureDate, days) }, providerIds);
  } catch (err) {
    const friendly = providerFriendlyError(err, "ignav");
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
