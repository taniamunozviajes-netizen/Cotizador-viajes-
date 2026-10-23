import { describe, expect, it } from "vitest";
import type { QuoteIntent } from "@/lib/quote/session";
import { EMPTY_SEARCH_STATE, type QuoteSearchState } from "../state";
import { MAX_RESULT_CHARS } from "../query";
import { makeFlight, syntheticMonth } from "../fixtures";
import { TOOLS, estimateToolUsd, getTool, runTool } from "./registry";
import { inProcessApi } from "./api";
import { gridCellsOf } from "./providerTools";
import { ToolError, type ApiCaller, type ApiPath, type ToolContext } from "./types";

const TODAY = "2026-10-20";

const TRIP: QuoteIntent = {
  route: { origins: ["TUC"], destinations: ["AEP"] },
  dateWindow: { start: "2027-03-15", windowDays: 17 },
  nightsRange: { min: 10, max: 14 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};

/** API falsa: registra las llamadas y responde lo que diga `reply` (sin proveedores). */
function fakeApi(reply: (path: ApiPath, body: Record<string, unknown>) => unknown) {
  const calls: Array<{ path: ApiPath; body: Record<string, unknown> }> = [];
  const api: ApiCaller = async (path, body) => {
    calls.push({ path, body: body as Record<string, unknown> });
    return reply(path, body as Record<string, unknown>);
  };
  return { api, calls };
}

function ctxOf(api: ApiCaller, state: QuoteSearchState = EMPTY_SEARCH_STATE, trip: QuoteIntent = TRIP): ToolContext {
  let n = 0;
  return { state, trip, api, today: TODAY, now: "2026-10-20T15:00:00.000Z", newId: (p) => `${p}${++n}` };
}

/** Las 30 fechas de enero 2027. */
const JANUARY = Array.from({ length: 30 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`);

async function stateWithMonth() {
  const { api } = fakeApi(() => ({ results: syntheticMonth("2027-01-01", 30, 40), combosRun: 30, combosFailed: 0, capped: false }));
  const r = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDates: JANUARY, sources: ["ignav"] }, ctxOf(api));
  if (!r.ok) throw new Error(r.error.message);
  return r;
}

describe("contrato del registry", () => {
  it("tiene las 13 tools (Fase 2 + calendario y confirmación), cada una con costo, readOnly y schema estricto", () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(
      [
        "compare_markets",
        "compare_options",
        "compare_structures",
        "confirm_bookable",
        "explore_dates",
        "price_calendar",
        "get_state",
        "price_context",
        "query_flights",
        "run_research",
        "search_flights",
        "update_search",
        "verify_price",
      ].sort(),
    );
    for (const t of TOOLS) {
      expect(["free", "paid", "quote-mutation"]).toContain(t.cost.kind);
      expect(typeof t.readOnly).toBe("boolean");
      expect(t.description.length).toBeGreaterThan(40);
      // Lo que gasta nunca es de solo lectura (deja la búsqueda en el estado).
      if (t.cost.kind === "paid") expect(t.readOnly).toBe(false);
    }
    // Las de análisis son gratis y no tocan nada.
    for (const name of ["get_state", "query_flights", "compare_options"]) {
      expect(getTool(name)?.cost.kind).toBe("free");
      expect(getTool(name)?.readOnly).toBe(true);
    }
    expect(getTool("update_search")?.cost.kind).toBe("quote-mutation");
  });

  it("una clave desconocida es un error (zod strict), no se ignora", async () => {
    const { api, calls } = fakeApi(() => ({}));
    const r = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-05", reservar: true }, ctxOf(api));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_args");
    expect(calls).toHaveLength(0);
  });

  it("tool inexistente → unknown_tool", async () => {
    const r = await runTool("book_flight", {}, ctxOf(fakeApi(() => ({})).api));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("unknown_tool");
  });

  it("estimador de costo: ITA y Google son gratis; Ignav se paga por combinación o por confirmación", () => {
    expect(estimateToolUsd("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDates: JANUARY, sources: ["ignav"] })).toBeCloseTo(0.06, 6);
    expect(estimateToolUsd("search_flights", { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12" })).toBe(0);
    expect(estimateToolUsd("search_flights", { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", sources: ["ita", "google", "ignav"] })).toBeCloseTo(0.002, 6);
    expect(estimateToolUsd("price_calendar", { origin: "TUC", destination: "AEP", startDate: "2027-01-01" })).toBe(0);
    expect(estimateToolUsd("explore_dates", { origin: "EZE", destination: "MAD", startDate: "2027-03-01", windowDays: 20, nightsMin: 7, nightsMax: 10 })).toBeCloseTo(0.01, 6);
    expect(estimateToolUsd("explore_dates", { origin: "EZE", destination: "MAD", startDate: "2027-03-01", windowDays: 20, nightsMin: 7, nightsMax: 10, verifyTop: 0 })).toBe(0);
    expect(estimateToolUsd("confirm_bookable", { ids: ["a", "b", "b"] })).toBeCloseTo(0.004, 6);
    expect(estimateToolUsd("query_flights", {})).toBe(0);
    expect(estimateToolUsd("run_research", { origins: ["EZE"], destinations: ["MAD", "BCN", "FCO", "LIS", "PAR", "LON"], startDate: "2027-03-01", nightsMin: 7, nightsMax: 10 })).toBeCloseTo(0.08, 6);
  });
});

describe("search_flights + query_flights (todos los vuelos de un mes)", () => {
  it("guarda el dataset, suma el costo y devuelve un resumen compacto", async () => {
    const { api, calls } = fakeApi(() => ({ results: syntheticMonth("2027-01-01", 30, 40), combosRun: 30, combosFailed: 0, capped: false }));
    const r = await runTool("search_flights", { origins: ["tuc"], destinations: ["AEP"], departureDates: JANUARY, sources: ["ignav"] }, ctxOf(api));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Mismo body que la tool homónima del MCP + la ventana de fechas, pax del pedido.
    expect(calls[0]).toMatchObject({
      path: "/api/flights",
      body: { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-01", departureDates: JANUARY, adults: 2, cabinClass: "economy", providers: ["ignav"] },
    });
    expect(r.state.searches).toHaveLength(1);
    expect(r.state.searches[0].rows).toHaveLength(1200);
    expect(r.state.budgetSpentUsd).toBeCloseTo(0.06, 6);
    expect(r.spentUsd).toBeCloseTo(0.06, 6);
    const out = r.output as { searchId: string; itineraries: number; top: unknown[] };
    expect(out).toMatchObject({ searchId: "s1", itineraries: 1200 });
    expect(out.top).toHaveLength(5);
    expect(JSON.stringify(out).length).toBeLessThan(5000);
  });

  it("query_flights responde sin llamar a la API y aplica las restricciones del pedido", async () => {
    const month = await stateWithMonth();
    const state: QuoteSearchState = {
      ...month.state,
      intent: { assumptions: [], requirements: [{ id: "r1", strength: "constraint", criterion: { kind: "maxStops", value: 0 } }] },
    };
    const { api, calls } = fakeApi(() => {
      throw new Error("no debería llamar a la API");
    });
    const r = await runTool("query_flights", { groupBy: "departureDate", sort: { by: "cheapest" } }, ctxOf(api, state));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(calls).toHaveLength(0);
    expect(r.state).toBe(state);
    const out = r.output as { appliedFilter: unknown; groupCount: number; top: Array<{ stops: number }> };
    expect(out.appliedFilter).toEqual({ maxStops: 0 });
    expect(out.groupCount).toBe(30);
    expect(out.top.every((t) => t.stops === 0)).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(MAX_RESULT_CHARS + 200);
    // Ajuste 2: el modelo nunca ve un priceUsd suelto, sino el total y el por persona (2 adultos).
    const row = out.top[0] as unknown as Record<string, unknown>;
    expect(row.priceUsd).toBeUndefined();
    expect(row.pax).toBe(2);
    expect(row.perPersonUsd).toBe(Math.round(((row.totalUsd as number) / 2) * 100) / 100);
    const stats = (out as unknown as { prices: { bookable: { totalUsd: { min: number }; perPersonUsd: { min: number } } } }).prices.bookable;
    expect(stats.perPersonUsd.min).toBe(Math.round((stats.totalUsd.min / 2) * 100) / 100);

    // Lo explícito pisa la restricción; y se puede pedir sin restricciones.
    const loose = await runTool("query_flights", { applyConstraints: false, limit: 3 }, ctxOf(api, state));
    expect(loose.ok && (loose.output as { matched: number }).matched).toBe(1200);
  });

  it("query_flights sin búsquedas o con una búsqueda inexistente → not_found", async () => {
    const api = fakeApi(() => ({})).api;
    const empty = await runTool("query_flights", {}, ctxOf(api));
    expect(!empty.ok && empty.error.code).toBe("not_found");
    const month = await stateWithMonth();
    const bad = await runTool("query_flights", { searchIds: ["s99"] }, ctxOf(api, month.state));
    expect(!bad.ok && bad.error.code).toBe("not_found");
  });

  it("guardas: fecha pasada no llega a la API", async () => {
    const { api, calls } = fakeApi(() => ({}));
    const r = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDate: "2026-09-01" }, ctxOf(api));
    expect(!r.ok && r.error.code).toBe("guard");
    expect(calls).toHaveLength(0);
    const pax = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-05", adults: 9, children: 2 }, ctxOf(api));
    expect(!pax.ok && pax.error.code).toBe("guard");
  });

  it("si el proveedor falla, el error vuelve tipado y el gasto queda registrado", async () => {
    const { api } = fakeApi(() => {
      throw new ToolError("provider_error", "Ignav no respondió");
    });
    const r = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-05", sources: ["ignav"] }, ctxOf(api));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatchObject({ code: "provider_error", message: "Ignav no respondió" });
    expect(r.state.searches[0]).toMatchObject({ status: "error", error: "Ignav no respondió" });
    expect(r.spentUsd).toBeCloseTo(0.002, 6);
    // ITA/Google caídos: error tipado, sin gasto.
    const ref = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-05" }, ctxOf(api));
    expect(!ref.ok && ref.error.code).toBe("provider_error");
    expect(ref.spentUsd).toBe(0);
  });
});

describe("fuentes: ITA + Google por defecto, Ignav para confirmar", () => {
  it("search_flights pide ITA y Google por (fuente, fecha, origen), sin gasto, y muestra lo parcial", async () => {
    const { api, calls } = fakeApi((_path, body) => ({
      results: [makeFlight({ date: body.departureDate as string, origin: (body.origins as string[])[0], destination: "AEP", priceUsd: 90, provider: "itamx", bookable: false })],
      combosRun: 2,
      combosFailed: 0,
    }));
    const partial: number[] = [];
    const ctx: ToolContext = { ...ctxOf(api), onDisplay: (d) => partial.push(d.kind === "flights" ? d.total : -1) };
    const r = await runTool("search_flights", { origins: ["TUC", "COR"], destinations: ["AEP", "EZE"], departureDates: ["2027-01-10", "2027-01-11"] }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 2 fuentes × 2 fechas × 2 orígenes, cada llamada con una sola fuente y un origen.
    expect(calls).toHaveLength(8);
    expect(calls.every((c) => (c.body.providers as string[]).length === 1 && (c.body.origins as string[]).length === 1)).toBe(true);
    expect(calls.filter((c) => (c.body.providers as string[])[0] === "itamx")).toHaveLength(4);
    expect(r.spentUsd).toBe(0);
    // Lo parcial mientras faltan llamadas; la última sale con el resultado final.
    expect(partial).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.output).toMatchObject({ bySource: { itamx: { itineraries: 8, minTotalUsd: 90, minPerPersonUsd: 45 } } });
    // Más de 60 combinaciones a ITA/Google: se elige primero con el calendario.
    const many = await runTool("search_flights", { origins: ["TUC", "COR"], destinations: ["AEP"], departureDates: JANUARY.concat(["2027-01-31"]) }, ctxOf(api));
    expect(!many.ok && many.error.code).toBe("guard");
  });

  it("search_flights con nights: ida y vuelta por día (vuelta = salida + nights), solo ITA/Google", async () => {
    const { api, calls } = fakeApi((_path, body) => ({
      results: [makeFlight({ date: body.departureDate as string, origin: "COR", destination: "MAD", priceUsd: 900, provider: "itamx", bookable: false })],
      combosRun: 1,
      combosFailed: 0,
    }));
    const r = await runTool("search_flights", { origins: ["COR"], destinations: ["MAD"], departureDates: ["2027-01-30", "2027-01-31"], nights: 7 }, ctxOf(api));
    expect(r.ok).toBe(true);
    expect(calls.map((c) => `${(c.body.providers as string[])[0]} ${c.body.departureDate}>${c.body.returnDate}`).sort()).toEqual([
      "gflights 2027-01-30>2027-02-06",
      "gflights 2027-01-31>2027-02-07",
      "itamx 2027-01-30>2027-02-06",
      "itamx 2027-01-31>2027-02-07",
    ]);
    expect(calls.every((c) => !("nights" in c.body))).toBe(true);
    // Ignav no recorre la ventana ida y vuelta (se confirma con confirm_bookable); nights sin ventana tampoco.
    const paid = await runTool("search_flights", { origins: ["COR"], destinations: ["MAD"], departureDates: ["2027-01-30"], nights: 7, sources: ["ignav"] }, ctxOf(api));
    expect(!paid.ok && paid.error.code).toBe("guard");
    const bad = await runTool("search_flights", { origins: ["COR"], destinations: ["MAD"], departureDate: "2027-01-30", nights: 7 }, ctxOf(api));
    expect(bad.ok).toBe(false);
  });

  it("price_calendar: ITA y Google por separado, unidos por día; si ITA falla queda Google con aviso", async () => {
    const { api, calls } = fakeApi((_path, body) => {
      if ((body.sources as string[])[0] === "itamx") throw new ToolError("provider_error", "itamx: sidecar apagado");
      return {
        days: [
          { date: "2027-01-01", price: 120, currency: "USD" },
          { date: "2027-01-02", price: 95, currency: "USD" },
        ],
        cheapestDate: "2027-01-02",
        cheapestPrice: 95,
      };
    });
    const r = await runTool("price_calendar", { origin: "TUC", destination: "AEP", startDate: "2027-01-01", days: 7 }, ctxOf(api));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(calls.map((c) => [c.path, c.body.referenceOnly, c.body.sources])).toEqual([
      ["/api/flights/calendar", true, ["itamx"]],
      ["/api/flights/calendar", true, ["gflights"]],
    ]);
    expect(r.spentUsd).toBe(0);
    expect(r.warnings.join(" ")).toMatch(/itamx/);
    expect(r.output).toMatchObject({ daysWithPrice: 2 });
    expect((r.output as { bestDates: unknown[] }).bestDates[0]).toEqual({ date: "2027-01-02", totalUsd: 95, perPersonUsd: 47.5, bySource: { gflights: 95 } });
    expect(r.display).toMatchObject({ kind: "calendar", tool: "price_calendar" });
  });

  it("confirm_bookable: el mismo vuelo en Ignav (los dos precios) o la tarifa más barata del día", async () => {
    const ita = makeFlight({ date: "2027-01-10", origin: "TUC", destination: "AEP", priceUsd: 90, flightNumber: "1501", provider: "itamx", bookable: false });
    const ita2 = makeFlight({ date: "2027-01-10", origin: "TUC", destination: "AEP", priceUsd: 80, flightNumber: "7777", provider: "itamx", bookable: false });
    const ignav = makeFlight({ date: "2027-01-10", origin: "TUC", destination: "AEP", priceUsd: 98, flightNumber: "1501" });
    const first = fakeApi(() => ({ results: [ita, ita2], combosRun: 1 }));
    const s = await runTool("search_flights", { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-10" }, ctxOf(first.api));
    if (!s.ok) throw new Error(s.error.message);
    const [cheap, same] = [...s.state.searches[0].rows].sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0));
    const { api, calls } = fakeApi(() => ({ results: [ignav], combosRun: 1 }));
    const r = await runTool("confirm_bookable", { ids: [same.id, cheap.id] }, { ...ctxOf(api, s.state), newId: (p) => `${p}9` });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Las dos opciones son del mismo día y ruta: una sola búsqueda (paga) en Ignav.
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-01-10", providers: ["ignav"] });
    expect(r.spentUsd).toBeCloseTo(0.002, 6);
    const out = r.output as { matches: Array<Record<string, unknown>>; confirmed: number };
    expect(out.confirmed).toBe(1);
    expect(out.matches[0]).toMatchObject({ id: same.id, status: "confirmed", referenceSource: "itamx", referenceTotalUsd: 90, bookableTotalUsd: 98, deltaUsd: 8 });
    expect(out.matches[1]).toMatchObject({ id: cheap.id, status: "not_found", cheapestBookableThatDay: { totalUsd: 98 } });
    // Las tarifas de Ignav quedan en el dataset, reservables, para el borrador.
    expect(r.state.searches.at(-1)).toMatchObject({ tool: "confirm_bookable", sources: ["ignav"] });
    const missing = await runTool("confirm_bookable", { ids: ["itamx-nada"] }, ctxOf(api, s.state));
    expect(!missing.ok && missing.error.code).toBe("not_found");
  });
});

describe("compare_options, verify_price y compare_structures resuelven ids del dataset", () => {
  it("compare_options: diferencia contra el más barato de SU fuente", async () => {
    const results = [
      makeFlight({ date: "2027-01-04", priceUsd: 900, provider: "itamx", flightNumber: "1" }),
      makeFlight({ date: "2027-01-04", priceUsd: 980, flightNumber: "2" }),
      makeFlight({ date: "2027-01-05", priceUsd: 1100, via: ["COR"], layovers: [70], flightNumber: "3" }),
    ];
    const { api } = fakeApi(() => ({ results, combosRun: 1 }));
    const s = await runTool("search_flights", { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-01-04" }, ctxOf(api));
    if (!s.ok) throw new Error(s.error.message);
    const ids = s.state.searches[0].rows.map((r) => r.id);
    const r = await runTool("compare_options", { ids: [...ids, "inexistente"] }, ctxOf(api, s.state));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.output as {
      options: Array<{ source: string; totalUsd: number; perPersonUsd: number; pax: number; deltaVsCheapestSameSourceTotalUsd: number }>;
      mixedSources: boolean;
      notFound: string[];
    };
    expect(out.mixedSources).toBe(true);
    expect(out.notFound).toEqual(["inexistente"]);
    const ref = out.options.find((o) => o.source === "reference");
    expect(ref?.deltaVsCheapestSameSourceTotalUsd).toBe(0);
    expect(out.options.find((o) => o.totalUsd === 1100)?.deltaVsCheapestSameSourceTotalUsd).toBe(120);
    expect(out.options.every((o) => o.perPersonUsd === Math.round((o.totalUsd / o.pax) * 100) / 100)).toBe(true);
  });

  it("verify_price manda la oferta cruda guardada y registra el costo; id inexistente → not_found", async () => {
    const offer = makeFlight({ date: "2027-01-04", priceUsd: 980 });
    const { api, calls } = fakeApi((path) => (path === "/api/flights" ? { results: [offer], combosRun: 1 } : { outcome: { status: "confirmed", deltaUsd: 0 } }));
    const s = await runTool("search_flights", { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-01-04" }, ctxOf(api));
    if (!s.ok) throw new Error(s.error.message);
    const id = s.state.searches[0].rows[0].id;
    const v = await runTool("verify_price", { id }, ctxOf(api, s.state));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(calls.at(-1)).toMatchObject({ path: "/api/flights/verify", body: { offer, pax: { adults: 2 } } });
    expect(v.output).toMatchObject({ itineraryId: id, status: "confirmed" });
    expect(v.state.budgetSpentUsd).toBeCloseTo(0.002, 6);

    const missing = await runTool("verify_price", { id: "ignav-nada" }, ctxOf(api, s.state));
    expect(!missing.ok && missing.error.code).toBe("not_found");
  });

  it("compare_structures es gratis y marca como verificadas solo las confirmadas", async () => {
    const out1 = { ...makeFlight({ date: "2027-01-04", flightNumber: "1" }), confidence: "confirmed" as const };
    const out2 = makeFlight({ date: "2027-01-04", flightNumber: "2", provider: "itamx" });
    const { api, calls } = fakeApi((path) => (path === "/api/flights" ? { results: [out1, out2], combosRun: 1 } : { structures: [] }));
    const s = await runTool("search_flights", { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-01-04" }, ctxOf(api));
    if (!s.ok) throw new Error(s.error.message);
    const [a, b] = s.state.searches[0].rows.map((r) => r.id);
    const r = await runTool("compare_structures", { outboundIds: [a, b] }, ctxOf(api, s.state));
    expect(r.ok).toBe(true);
    expect(calls.at(-1)?.body.verifiedIds).toEqual([out1.id]);
    expect(r.ok && r.state).toBe(s.state);
  });
});

describe("update_search devuelve un diff (no aplica en silencio)", () => {
  it("caso 3: 'ahora probá abril' cambia solo el mes; pax y ruta se conservan", async () => {
    const api = fakeApi(() => ({})).api;
    const ctx = ctxOf(api);
    const r = await runTool("update_search", { departureStart: "2027-04-15" }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state).toBe(ctx.state);
    const out = r.output as { pending: boolean; diff: string[]; proposal: { kind: string; patch: QuoteIntent; needsSearch: boolean } };
    expect(out.pending).toBe(true);
    expect(out.diff).toEqual(["Salida: 15/03/27 – 31/03/27 → 15/04/27 – 01/05/27"]);
    expect(out.proposal).toMatchObject({ kind: "apply_intent", needsSearch: true, patch: { dateWindow: { start: "2027-04-15", windowDays: 17 } } });
    expect(Object.keys(out.proposal.patch)).toEqual(["dateWindow"]);
  });

  it("caso 4: una restricción nueva no pide búsqueda (se resuelve con query_flights)", async () => {
    const r = await runTool(
      "update_search",
      { addRequirements: [{ strength: "constraint", criterion: { kind: "maxPriceUsd", value: 1500, per: "person" }, text: "≤ 1500 por persona" }] },
      ctxOf(fakeApi(() => ({})).api),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = r.output as { diff: string[]; proposal: { needsSearch: boolean }; requirements: { add: Array<{ id: string }> } };
    expect(out.diff).toEqual(["Restricción nueva: hasta US$ 1500 por persona"]);
    expect(out.proposal.needsSearch).toBe(false);
    expect(out.requirements.add[0].id).toBe("req1");
  });

  it("guardas en el cambio: fecha pasada, IATA inválida, pax > 9", async () => {
    const api = fakeApi(() => ({})).api;
    for (const args of [{ departureStart: "2026-01-01" }, { destinations: ["MADRID"] }, { adults: 8, children: 3 }]) {
      const r = await runTool("update_search", args, ctxOf(api));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(["guard", "invalid_args"]).toContain(r.error.code);
    }
  });
});

describe("explore_dates", () => {
  it("separa el mínimo de referencia del vendible verificado en la grilla", () => {
    const cells = gridCellsOf([
      { departureDate: "2027-03-01", returnDate: "2027-03-08", nights: 7, price: 700, currency: "USD", priceKind: "reference", sellableUsd: 760 },
      { departureDate: "2027-03-02", returnDate: "2027-03-09", nights: 7, price: 650, currency: "ARS", priceKind: "reference" },
    ]);
    expect(cells).toEqual([
      { departureDate: "2027-03-01", returnDate: "2027-03-08", nights: 7, priceUsd: 700, source: "reference" },
      { departureDate: "2027-03-01", returnDate: "2027-03-08", nights: 7, priceUsd: 760, source: "bookable" },
      { departureDate: "2027-03-02", returnDate: "2027-03-09", nights: 7, priceUsd: null, source: "reference" },
    ]);
  });
});

describe("llamador en proceso", () => {
  it("invoca el handler real de la ruta (sin HTTP) y traduce los errores de validación", async () => {
    const ok = (await inProcessApi("/api/flights/compare-structures", { outbounds: [], inbounds: [] })) as Record<string, unknown>;
    expect(ok).toBeTypeOf("object");
    await expect(inProcessApi("/api/flights/compare-structures", { outbounds: "x" })).rejects.toMatchObject({ code: "invalid_args" });
  });
});

describe("plazos: lo lento sigue en la pestaña", () => {
  it("explore_dates en streaming: al vencer el plazo devuelve la grilla de referencia y difiere la verificación", async () => {
    const grid = { cells: [{ departureDate: "2027-03-01", returnDate: "2027-03-08", nights: 7, price: 700, currency: "USD", priceKind: "reference" }], attempts: [{ id: "gflights", status: "ok", cells: 1 }] };
    const shown: string[] = [];
    const deferred: Promise<unknown>[] = [];
    const ctx: ToolContext = {
      ...ctxOf(fakeApi(() => ({})).api),
      apiEvents: async (_path, _body, _signal, onEvent) => {
        onEvent("grid", grid);
        await new Promise((r) => setTimeout(r, 120));
        onEvent("result", { ...grid, cheapestSellable: { price: 760 } });
      },
      deadline: Date.now() + 30,
      onDisplay: (d) => shown.push(d.kind === "grid" && d.partial ? "parcial" : "completa"),
      defer: (work) => deferred.push(work),
    };
    const r = await runTool("explore_dates", { origin: "EZE", destination: "MAD", startDate: "2027-03-01", windowDays: 7, nightsMin: 7, nightsMax: 7 }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.output).toMatchObject({ partial: true, cellsWithPrice: 1 });
    expect(r.warnings.join(" ")).toMatch(/pestaña Fechas/);
    expect(deferred).toHaveLength(1);
    await deferred[0];
    expect(shown).toEqual(["parcial", "completa"]);
  });

  it("price_calendar: si ITA no llega a tiempo, devuelve Google y el calendario se completa después", async () => {
    const deferred: Promise<unknown>[] = [];
    const shown: number[] = [];
    const api: ApiCaller = async (_path, body) => {
      const src = ((body as { sources: string[] }).sources ?? [])[0];
      if (src === "itamx") await new Promise((r) => setTimeout(r, 120));
      return { days: [{ date: "2027-01-01", price: src === "itamx" ? 80 : 95, currency: "USD" }], cheapestDate: "2027-01-01", cheapestPrice: src === "itamx" ? 80 : 95 };
    };
    const ctx: ToolContext = {
      ...ctxOf(api),
      deadline: Date.now() + 30,
      onDisplay: (d) => shown.push(d.kind === "calendar" ? Number((d.calendar as { cheapestPrice: number }).cheapestPrice) : -1),
      defer: (work) => deferred.push(work),
    };
    const r = await runTool("price_calendar", { origin: "TUC", destination: "AEP", startDate: "2027-01-01", days: 7 }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.output).toMatchObject({ sources: expect.arrayContaining([expect.objectContaining({ id: "itamx", status: "timeout" })]) });
    await deferred[0];
    // Google primero (95); cuando llega ITA, la pestaña se actualiza con el más barato (80).
    expect(shown).toEqual([95, 80]);
  });
});
