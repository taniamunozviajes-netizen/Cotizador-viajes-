/**
 * Tools locales: leen el estado del copiloto y su dataset, sin llamar a proveedores.
 * `query_flights` es la pieza clave (§13.1): la IA hace muchas consultas baratas
 * sobre el mismo dataset en vez de leer el crudo o volver a buscar.
 */

import { z } from "zod";
import type { QuoteIntent } from "@/lib/quote/session";
import { intentDiff, intentPatch } from "@/lib/quote/refineIntent";
import type { ProposalAction } from "../thread";
import { findRow, rowsOf, type FlightRow, type Requirement } from "../state";
import { criterionLabel } from "../presentation";
import { BRIEF_FIELDS, assumptionDrafts } from "../assumptions";
import { MAX_RESULT_CHARS, filterFromRequirements, queryFlights, sortRows } from "../query";
import { checkDates, checkIata, checkPax, emptyGuard } from "../guards";
import { explicitPrices, explicitRow, payingPax, perPerson, rowPax, searchMins, searchPax } from "../pricing";
import { flightFilter, groupBy, iata, isoDate, paxFields, requirementCriterion, sortSpec } from "./schemas";
import { ToolError, defineTool } from "./types";

/** Tope de gasto por pedido (IA + proveedores), decisión de la usuaria. */
export const REQUEST_BUDGET_USD = 0.5;

const payingPaxOf = (trip: QuoteIntent) => payingPax(trip.passengers);

// ---------------------------------------------------------------- get_state

export const getState = defineTool({
  name: "get_state",
  description:
    "Estado actual de la cotización: pedido (ruta, fechas, pax), supuestos, restricciones y preferencias, búsquedas hechas " +
    "(id, fuente, cantidad de itinerarios, mínimos por fuente, costo), foco de la UI, decisiones y gasto del pedido.",
  input: z.object({}).strict(),
  cost: { kind: "free" },
  readOnly: true,
  apiPath: null,
  async run(_a, ctx) {
    const s = ctx.state;
    return {
      state: s,
      output: {
        trip: ctx.trip,
        assumptions: s.intent.assumptions,
        requirements: s.intent.requirements,
        searches: s.searches.map((x) => {
          return {
            id: x.id,
            tool: x.tool,
            at: x.at,
            status: x.status,
            ...(x.error ? { error: x.error } : {}),
            params: x.params,
            sources: x.sources,
            itineraries: x.rows.length,
            gridCells: x.grid?.length,
            ...searchMins(x.rows, searchPax(x, payingPaxOf(ctx.trip))),
            costUsd: x.costUsd,
            truncated: x.truncated,
          };
        }),
        focus: s.focus,
        decisions: s.decisions.slice(-10),
        budgetSpentUsd: s.budgetSpentUsd,
        budgetLeftUsd: Math.max(0, Math.round((REQUEST_BUDGET_USD - s.budgetSpentUsd) * 10000) / 10000),
      },
    };
  },
});

// ---------------------------------------------------------------- query_flights

const queryInput = z
  .object({
    /** Búsquedas a consultar (todas si se omite). */
    searchIds: z.array(z.string().min(1)).max(20).optional(),
    filter: flightFilter.optional(),
    sort: sortSpec.optional(),
    groupBy: groupBy.optional(),
    limit: z.number().int().min(1).max(25).optional(),
    topPerGroup: z.number().int().min(1).max(5).optional(),
    /** Aplicar las RESTRICCIONES del pedido (default true). Lo explícito de `filter` las pisa. */
    applyConstraints: z.boolean().optional(),
  })
  .strict();

export const queryFlightsTool = defineTool({
  name: "query_flights",
  description:
    "Consulta DETERMINISTA y gratis sobre los itinerarios ya buscados (una o varias búsquedas, p. ej. todos los vuelos de un mes): " +
    "filtrar (precio, escalas, escala máxima, horarios, días, aerolínea, aeropuerto, fuente), ordenar (campo o perfil: cheapest, " +
    "shortestLayover, fastest, bestValue, bestSchedule, bestOverall), agrupar (fecha, aerolínea, aeropuerto…) y resumir " +
    "(mín/p25/mediana/p75/máx por grupo, SEPARADO por fuente referencia/reservable). Devuelve resumen + top-N con ids. " +
    "En ida y vuelta, stops y maxStops son escalas POR TRAMO (1 de ida + 1 de vuelta = 1). Usala en vez de volver a buscar.",
  input: queryInput,
  cost: { kind: "free" },
  readOnly: true,
  apiPath: null,
  async run(a, ctx) {
    if (ctx.state.searches.length === 0) throw new ToolError("not_found", "Todavía no hay búsquedas: no hay dataset para consultar.");
    const unknown = (a.searchIds ?? []).filter((id) => !ctx.state.searches.some((s) => s.id === id));
    if (unknown.length) throw new ToolError("not_found", `No existen las búsquedas: ${unknown.join(", ")}.`);
    const rows = rowsOf(ctx.state, a.searchIds);
    const base = a.applyConstraints === false ? {} : filterFromRequirements(ctx.state.intent.requirements);
    const filter = { ...base, ...(a.filter ?? {}) };
    const result = queryFlights(rows, {
      filter,
      sort: a.sort,
      groupBy: a.groupBy,
      limit: a.limit,
      topPerGroup: a.topPerGroup,
      payingPax: payingPaxOf(ctx.trip),
    });
    // Precios al modelo: total del grupo y por persona, con los pax de la búsqueda de cada fila.
    const fallback = payingPaxOf(ctx.trip);
    const paxOfId = (id: string) => {
      const r = findRow(ctx.state, id);
      return r ? rowPax(ctx.state, r, fallback) : fallback;
    };
    const paxSet = new Set(rows.map((r) => rowPax(ctx.state, r, fallback)));
    const statsPax = paxSet.size === 1 ? [...paxSet][0] : paxSet.size === 0 ? fallback : null;
    let output = {
      appliedFilter: filter,
      ...result,
      pax: statsPax ?? [...paxSet].sort(),
      prices: explicitPrices(result.prices, statsPax),
      ...(result.groups ? { groups: result.groups.map((g) => ({ ...g, prices: explicitPrices(g.prices, statsPax, true) })) } : {}),
      top: result.top.map((r) => explicitRow(r, paxOfId(r.id))),
      ...(statsPax === null ? { note: "Las búsquedas tienen pasajeros distintos: el por persona va en cada fila del top." } : {}),
    };
    // Con los dos precios explícitos el resultado crece: se recorta igual que en el motor.
    while (JSON.stringify(output).length > MAX_RESULT_CHARS) {
      if (output.top.length > 3) output = { ...output, top: output.top.slice(0, Math.ceil(output.top.length * 0.8)), truncated: true };
      else if (output.groups && output.groups.length > 5) output = { ...output, groups: output.groups.slice(0, Math.ceil(output.groups.length * 0.8)), truncated: true };
      else break;
    }
    return { state: ctx.state, output };
  },
});

// ---------------------------------------------------------------- compare_options

export const compareOptions = defineTool({
  name: "compare_options",
  description:
    "Compara lado a lado 2 a 6 itinerarios del dataset por id: precio, fuente, escalas y su duración, horarios, equipaje, y " +
    "la diferencia contra el más barato DE SU MISMA FUENTE (nunca resta referencia contra reservable).",
  input: z.object({ ids: z.array(z.string().min(1)).min(2).max(6) }).strict(),
  cost: { kind: "free" },
  readOnly: true,
  apiPath: null,
  async run(a, ctx) {
    const found: FlightRow[] = [];
    const missing: string[] = [];
    for (const id of [...new Set(a.ids)]) {
      const r = findRow(ctx.state, id);
      if (r) found.push(r);
      else missing.push(id);
    }
    if (found.length === 0) throw new ToolError("not_found", `Ninguno de los ids existe: ${missing.join(", ")}.`);
    const minBySource = new Map<string, number>();
    for (const r of found) {
      if (r.priceUsd === null) continue;
      minBySource.set(r.source, Math.min(minBySource.get(r.source) ?? Infinity, r.priceUsd));
    }
    const options = found.map((r) => {
      const min = minBySource.get(r.source);
      const pax = rowPax(ctx.state, r, payingPaxOf(ctx.trip));
      const delta = r.priceUsd !== null && min !== undefined ? Math.round((r.priceUsd - min) * 100) / 100 : null;
      return {
        id: r.id,
        source: r.source,
        provider: r.provider,
        totalUsd: r.priceUsd,
        perPersonUsd: r.priceUsd === null ? null : perPerson(r.priceUsd, pax),
        pax,
        deltaVsCheapestSameSourceTotalUsd: delta,
        deltaVsCheapestSameSourcePerPersonUsd: delta === null ? null : perPerson(delta, pax),
        departureDate: r.departureDate,
        returnDate: r.returnDate,
        departureTime: r.departureTime,
        arrivalTime: r.arrivalTime,
        route: `${r.origin}-${r.destination}`,
        stops: r.stops,
        layovers: r.layovers,
        longestLayoverMinutes: r.longestLayoverMinutes,
        durationMinutes: r.durationMinutes,
        carriers: r.carriers,
        checkedBags: r.checkedBags,
        selfTransfer: r.selfTransfer,
      };
    });
    const first = (by: "cheapest" | "shortestLayover" | "fastest") => sortRows(found, { by })[0]?.id ?? null;
    return {
      state: ctx.state,
      output: {
        options,
        rankings: { cheapest: first("cheapest"), shortestLayover: first("shortestLayover"), fastest: first("fastest") },
        mixedSources: new Set(found.map((r) => r.source)).size > 1,
        ...(missing.length ? { notFound: missing } : {}),
      },
    };
  },
});

// ---------------------------------------------------------------- update_search

const updateSearchInput = z
  .object({
    origins: z.array(iata).min(1).max(4).optional(),
    destinations: z.array(iata).min(1).max(8).optional(),
    departureStart: isoDate.optional(),
    windowDays: z.number().int().min(1).max(60).optional(),
    nightsMin: z.number().int().min(1).max(60).optional(),
    nightsMax: z.number().int().min(1).max(60).optional(),
    ...paxFields,
    /** Requisitos nuevos del cliente (restricción filtra, preferencia ordena). */
    addRequirements: z
      .array(z.object({ strength: z.enum(["constraint", "preference"]), criterion: requirementCriterion, text: z.string().max(200).optional() }).strict())
      .max(10)
      .optional(),
    removeRequirementIds: z.array(z.string().min(1)).max(10).optional(),
    /**
     * Lo que se asume para poder avanzar (se declara al vendedor), con el chip de la ficha
     * que toca: así lo marca como supuesto en vez de repetirlo suelto.
     */
    assumptions: z
      .array(
        z.union([
          z.string().min(1).max(200),
          z.object({ field: z.enum(BRIEF_FIELDS).optional(), text: z.string().min(1).max(200) }).strict(),
        ]),
      )
      .max(5)
      .optional(),
  })
  .strict();

export const updateSearch = defineTool({
  name: "update_search",
  description:
    "Propone cambiar el pedido (ruta, fechas, noches, pasajeros) y/o sus restricciones y preferencias. NO aplica nada: devuelve " +
    "el DIFF (\"Salida: 15/03 → 01/04\") como cambio pendiente que el vendedor confirma. Solo cambia lo que se pide; el resto se conserva. " +
    "Cada supuesto va con el campo que toca (route, dates, nights o pax) y uno por campo: {field: \"pax\", text: \"1 adulto\"}.",
  input: updateSearchInput,
  cost: { kind: "quote-mutation" },
  readOnly: true,
  apiPath: null,
  async run(a, ctx) {
    const before = ctx.trip;
    const after: QuoteIntent = { ...before };
    if (a.origins || a.destinations) {
      after.route = {
        origins: a.origins ?? before.route?.origins ?? [],
        destinations: a.destinations ?? before.route?.destinations ?? [],
      };
    }
    if (a.departureStart || a.windowDays) {
      const start = a.departureStart ?? before.dateWindow?.start;
      if (!start) throw new ToolError("guard", "Para cambiar la ventana hace falta la fecha de salida (departureStart).");
      after.dateWindow = { start, windowDays: a.windowDays ?? before.dateWindow?.windowDays ?? 1 };
    }
    if (a.nightsMin !== undefined || a.nightsMax !== undefined) {
      const min = a.nightsMin ?? before.nightsRange?.min ?? a.nightsMax!;
      const max = a.nightsMax ?? before.nightsRange?.max ?? a.nightsMin!;
      if (min > max) throw new ToolError("guard", `Noches: el mínimo (${min}) supera al máximo (${max}).`);
      after.nightsRange = { min, max };
    }
    if ([a.adults, a.children, a.infantsInSeat, a.infantsOnLap].some((x) => x !== undefined)) {
      const p = before.passengers ?? { adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 };
      after.passengers = {
        adults: a.adults ?? p.adults,
        children: a.children ?? p.children,
        infantsInSeat: a.infantsInSeat ?? p.infantsInSeat,
        infantsOnLap: a.infantsOnLap ?? p.infantsOnLap,
      };
    }

    // Guardas sobre lo que cambia (no se valida de nuevo lo que el vendedor ya tenía).
    const g = emptyGuard();
    if (a.origins) checkIata(a.origins, "Origen", g);
    if (a.destinations) checkIata(a.destinations, "Destino", g);
    if (after.dateWindow && (a.departureStart || a.windowDays)) {
      checkDates({ departureDate: after.dateWindow.start, windowDays: after.dateWindow.windowDays }, ctx.today, g);
    }
    if (after.passengers && after.passengers !== before.passengers) checkPax(after.passengers, g);
    if (g.errors.length) throw new ToolError("guard", g.errors.join(" "), g);

    const removed = ctx.state.intent.requirements.filter((r) => a.removeRequirementIds?.includes(r.id));
    const missing = (a.removeRequirementIds ?? []).filter((id) => !removed.some((r) => r.id === id));
    if (missing.length) throw new ToolError("not_found", `No existen los requisitos: ${missing.join(", ")}.`);
    const added: Requirement[] = (a.addRequirements ?? []).map((r) => ({ id: ctx.newId("req"), ...r }));

    const assumptions = assumptionDrafts(a.assumptions);
    const diff = [
      ...intentDiff(before, after),
      ...added.map((r) => `${r.strength === "constraint" ? "Restricción" : "Preferencia"} nueva: ${criterionLabel(r.criterion)}`),
      ...removed.map((r) => `Se quita: ${criterionLabel(r.criterion)}`),
      ...assumptions.map((x) => `Supuesto: ${x.text}`),
    ];
    const patch = intentPatch(before, after);
    // Cambian lo que se busca: ruta, fechas, noches o pasajeros. Un requisito nuevo
    // se resuelve con query_flights sobre lo que ya hay.
    const needsSearch = Object.keys(patch).length > 0;
    const proposal: ProposalAction = { kind: "apply_intent", patch, diff, needsSearch };
    return {
      state: ctx.state,
      warnings: g.warnings,
      output: {
        pending: true,
        diff,
        proposal,
        requirements: { add: added, removeIds: removed.map((r) => r.id) },
        assumptions,
        unchanged: diff.length === 0,
        ...(added.length && !needsSearch ? { hint: "Las restricciones nuevas se aplican con query_flights: no hace falta buscar de nuevo." } : {}),
      },
    };
  },
});

export const stateTools = [getState, updateSearch, queryFlightsTool, compareOptions];
