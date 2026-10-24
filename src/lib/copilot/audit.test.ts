import { describe, expect, it } from "vitest";
import { makeFlight } from "./fixtures";
import { EMPTY_SEARCH_STATE, buildSearchRecord, searchStateReducer, type QuoteSearchState } from "./state";
import { auditDataset, evidenceText, guardAudit, guardLine, parseAmount, priceMentions, stepAudit } from "./audit";
import type { TurnActivity } from "./activity";

/** Una búsqueda de 12 vuelos para 2 pasajeros: 3 directos, el resto con una escala de 60 a 400 min. */
function stateWithSearch(): QuoteSearchState {
  const results = Array.from({ length: 12 }, (_, i) =>
    makeFlight({
      date: "2026-11-11",
      origin: "COR",
      destination: "MAD",
      depMin: 600 + i * 10,
      via: i < 3 ? [] : ["GRU"],
      layovers: i < 3 ? [] : [60 + i * 30],
      carrier: i % 2 ? "UX" : "IB",
      flightNumber: String(400 + i),
      priceUsd: 1000 + i * 100,
      provider: i % 4 === 0 ? "itamx" : "ignav",
      checkedBags: 1,
    }),
  );
  const rec = buildSearchRecord({ id: "s1", tool: "search_flights", params: { adults: 2 }, at: "2026-10-24T12:00:00Z", costUsd: 0.01, results });
  return searchStateReducer(EMPTY_SEARCH_STATE, { type: "ADD_SEARCH", search: rec });
}

describe("auditoría contra el dataset", () => {
  it("search_flights: guarda el dataset entero y qué filas recibió la IA", () => {
    const state = stateWithSearch();
    const ids = state.searches[0].rows.map((r) => r.id);
    const audit = stepAudit("search_flights", { origin: "COR" }, { searchId: "s1", itineraries: 12, top: ids.slice(0, 5).map((id) => ({ id })) }, state);
    expect(audit).toMatchObject({ searchIds: ["s1"], total: 12, seenIds: ids.slice(0, 5), args: { origin: "COR" } });

    const d = auditDataset(audit, state, 1);
    expect(d.available).toBe(true);
    expect(d.rows).toHaveLength(12);
    expect(d.rows.filter((r) => r.seen)).toHaveLength(5);
    // Número de vuelo de la oferta cruda y precio por persona con los pax de la búsqueda.
    const cheapest = d.rows[0];
    expect(cheapest.outbound).toBe("IB 4000");
    expect(cheapest.pax).toBe(2);
    expect(cheapest.perPersonUsd).toBe(500);
    expect(d.bySource.map((b) => b.provider).sort()).toEqual(["ignav", "itamx"]);
    expect(d.prices.reference?.min).toBe(1000);
  });

  it("query_flights: cada fila dice qué criterio no cumple, y las que cumplen van primero", () => {
    const state = stateWithSearch();
    const audit = stepAudit(
      "query_flights",
      { sort: { by: "cheapest" } },
      { appliedFilter: { maxLayoverMinutes: 200, source: "bookable" }, total: 12, matched: 4, top: [] },
      state,
    );
    expect(audit.searchIds).toEqual(["s1"]);
    expect(audit).toMatchObject({ sort: "cheapest", matched: 4 });

    const d = auditDataset(audit, state);
    const ok = d.rows.filter((r) => !r.fails.length);
    expect(ok.every((r) => r.row.source === "bookable" && (r.row.longestLayoverMinutes ?? 0) <= 200)).toBe(true);
    expect(d.rows.indexOf(ok[ok.length - 1])).toBe(ok.length - 1);
    expect(d.rows.find((r) => r.row.provider === "itamx")?.fails).toContain("fuente");
    expect(d.rows.some((r) => r.fails.includes("escala larga"))).toBe(true);
  });

  it("si la búsqueda ya no está guardada, lo dice", () => {
    const d = auditDataset({ args: {}, searchIds: ["viejo"], seenIds: [] }, stateWithSearch());
    expect(d.available).toBe(false);
  });
});

describe("guarda honesta", () => {
  it("lee montos en formato argentino y en inglés", () => {
    expect(parseAmount("1.234")).toBe(1234);
    expect(parseAmount("1.234,50")).toBe(1234.5);
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("1,234")).toBe(1234);
    expect(parseAmount("12,5")).toBe(12.5);
    expect(parseAmount("80")).toBe(80);
  });

  it("cada monto citado apunta a las filas que tienen ese precio (total o por persona)", () => {
    const state = stateWithSearch();
    const [m1, m2, m3] = priceMentions("La más barata sale US$ 1.000 (US$ 500 por persona). Es US$ 37 más que otra.", state, 1);
    const cheapest = state.searches[0].rows.find((r) => r.priceUsd === 1000)!.id;
    expect(m1).toMatchObject({ raw: "US$ 1.000", amountUsd: 1000 });
    expect(m1.ids).toContain(cheapest);
    expect(m2.ids).toContain(cheapest);
    expect(m3.ids).toEqual([]);
  });

  it("no promete más de lo que revisó", () => {
    const g = guardAudit("Sale US$ 1.000.", "retry", [999, 999], stateWithSearch());
    expect(g.rejected).toEqual([999]);
    expect(guardLine(g)).toMatch(/primer borrador.*999.*rehízo/);
    expect(guardLine({ ...g, status: "fallback" })).toMatch(/reemplazó/);
    expect(guardLine(undefined, "n/a")).toMatch(/No hubo respuesta/);
    for (const st of ["ok", "retry", "fallback", "n/a"] as const) expect(guardLine({ ...g, status: st })).not.toMatch(/cero/i);
  });
});

describe("respaldo para copiar", () => {
  it("incluye el dataset, los vuelos de la recomendada y la guarda", () => {
    const state = stateWithSearch();
    const rows = state.searches[0].rows;
    const pick = rows.find((r) => r.priceUsd === 1100)!;
    const run: TurnActivity = {
      id: "t1",
      at: "2026-10-24T12:00:00Z",
      request: "Madrid desde Córdoba",
      status: "done",
      understood: { trip: ["COR → MAD"], assumptions: [], requirements: [] },
      steps: [
        {
          id: "c1",
          tool: "search_flights",
          label: "Buscar vuelos",
          params: [],
          status: "ok",
          at: "2026-10-24T12:00:00Z",
          ms: 1000,
          estimateUsd: 0,
          costUsd: 0.01,
          audit: { args: {}, searchIds: ["s1"], total: 12, seenIds: rows.slice(0, 5).map((r) => r.id) },
        },
      ],
      recommendation: { picks: [{ label: "Más barato reservable", id: pick.id, source: pick.source, provider: pick.provider, totalUsd: 1100 }], reasons: [] },
      answer: { source: "ai", stoppedBy: "answer", guard: "ok", excerpt: "" },
      guardAudit: guardAudit("Sale US$ 1.100.", "ok", [], state),
    };
    const text = evidenceText(run, state);
    expect(text).toContain("12 itinerarios");
    expect(text).toContain("la IA recibió 5 fila por fila");
    expect(text).toContain("UX 4010");
    expect(text).toContain(`US$ 1.100 → ${pick.id}`);
    expect(text).toContain("La guarda revisó la respuesta");
  });
});
