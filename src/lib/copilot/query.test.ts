import { describe, expect, it } from "vitest";
import { buildSearchRecord, type FlightRow } from "./state";
import { MAX_RESULT_CHARS, filterFromRequirements, priceStats, queryFlights } from "./query";
import { makeFlight, syntheticMonth } from "./fixtures";

const rowsOf = (results = syntheticMonth()) =>
  buildSearchRecord({ id: "s1", tool: "search_flights", params: {}, at: "2026-10-20T00:00:00Z", costUsd: 0, results }).rows;

describe("query_flights — mes sintético (30 días × 40 itinerarios)", () => {
  const rows = rowsOf();

  it("filtra + agrupa por fecha + top-N en menos de 50 ms", () => {
    expect(rows.length).toBe(1200);
    // Primera corrida para calentar el JIT; se mide la segunda.
    queryFlights(rows, { filter: { maxStops: 1, maxLayoverMinutes: 180 }, groupBy: "departureDate" });
    const t0 = performance.now();
    const r = queryFlights(rows, {
      filter: { maxStops: 1, maxLayoverMinutes: 180, departureTime: { from: "06:00", to: "20:00" }, source: "bookable" },
      sort: { by: "shortestLayover" },
      groupBy: "departureDate",
      topPerGroup: 1,
    });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(50);
    expect(r.groupCount).toBe(30);
    expect(r.groups?.[0].key).toBe("2027-01-01");
    expect(r.matched).toBeGreaterThan(0);
    for (const row of r.top) {
      expect(row.stops).toBeLessThanOrEqual(1);
      expect(row.longestLayoverMinutes).toBeLessThanOrEqual(180);
      expect(row.source).toBe("bookable");
    }
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });

  it("perfil bestOverall (motor de scoring) también entra en el presupuesto de tiempo", () => {
    const t0 = performance.now();
    const r = queryFlights(rows, { sort: { by: "bestOverall" }, limit: 10 });
    expect(performance.now() - t0).toBeLessThan(50);
    expect(r.top).toHaveLength(10);
  });

  it("caso 19 del banco: escala más corta y más barato en todo el mes, con fecha, fuente e id", () => {
    const shortest = queryFlights(rows, { sort: { by: "shortestLayover" }, limit: 3 });
    const cheapest = queryFlights(rows, { sort: { by: "cheapest" }, limit: 3 });
    const all = rows.filter((r) => r.priceUsd !== null);
    const minLay = Math.min(...all.map((r) => r.longestLayoverMinutes ?? Infinity));
    const minPrice = Math.min(...all.map((r) => r.priceUsd as number));
    expect(shortest.top[0].longestLayoverMinutes).toBe(minLay);
    expect(cheapest.top[0].priceUsd).toBe(minPrice);
    for (const t of [...shortest.top, ...cheapest.top]) {
      expect(t.id).toMatch(/^(ignav|itamx)-/);
      expect(t.departureDate).toMatch(/^2027-01-/);
      expect(["bookable", "reference"]).toContain(t.source);
    }
  });

  it("la salida no crece con el dataset: top acotado y tamaño bajo el tope", () => {
    const r = queryFlights(rows, { groupBy: "departureDate", topPerGroup: 5, limit: 25 });
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(r.truncated).toBe(true);
  });
});

describe("query_flights — semántica", () => {
  const F = (spec: Parameters<typeof makeFlight>[0]) => makeFlight(spec);
  const rows: FlightRow[] = rowsOf([
    F({ date: "2027-01-04", priceUsd: 100, provider: "itamx", flightNumber: "1" }), // lunes, referencia, directo 06:00
    F({ date: "2027-01-04", priceUsd: 140, via: ["COR"], layovers: [60], depMin: 600, flightNumber: "2", carrier: "LA" }),
    F({ date: "2027-01-05", priceUsd: 120, via: ["MDZ"], layovers: [400], depMin: 1380, flightNumber: "3", checkedBags: 1 }),
    F({ date: "2027-01-09", priceUsd: 200, flightNumber: "4", depMin: 120 }), // sábado de madrugada
  ]);

  it("estadísticas separadas por fuente: nunca mezcla referencia con reservable", () => {
    const r = queryFlights(rows);
    expect(r.prices.reference).toEqual({ count: 1, min: 100, p25: 100, median: 100, p75: 100, max: 100 });
    expect(r.prices.bookable?.count).toBe(3);
    expect(r.prices.bookable?.min).toBe(120);
  });

  it("percentiles por interpolación", () => {
    expect(priceStats([100, 200, 300, 400])).toEqual({ count: 4, min: 100, p25: 175, median: 250, p75: 325, max: 400 });
    expect(priceStats([])).toBeNull();
  });

  it("filtros: días de semana, horario que cruza medianoche, aerolínea, vía, equipaje", () => {
    const ids = (q: Parameters<typeof queryFlights>[1]) => queryFlights(rows, q).top.map((t) => t.departureDate + "@" + t.departureTime);
    expect(ids({ filter: { weekdays: [6] } })).toEqual(["2027-01-09@02:00"]);
    expect(ids({ filter: { departureTime: { from: "22:00", to: "03:00" } } }).sort()).toEqual(["2027-01-05@23:00", "2027-01-09@02:00"]);
    expect(ids({ filter: { airlines: ["la"] } })).toEqual(["2027-01-04@10:00"]);
    expect(ids({ filter: { via: ["MDZ"] } })).toEqual(["2027-01-05@23:00"]);
    expect(ids({ filter: { excludeVia: ["MDZ", "COR"] } })).toHaveLength(2);
    expect(ids({ filter: { checkedBag: true } })).toEqual(["2027-01-05@23:00"]);
    expect(ids({ filter: { dateFrom: "2027-01-05", dateTo: "2027-01-05" } })).toEqual(["2027-01-05@23:00"]);
  });

  it("precio por persona se compara contra el total del grupo", () => {
    expect(queryFlights(rows, { filter: { maxPriceUsd: 70, pricePer: "person" }, payingPax: 2 }).matched).toBe(3);
    expect(queryFlights(rows, { filter: { maxPriceUsd: 70 }, payingPax: 2 }).matched).toBe(0);
  });

  it("escala máxima: un directo espera 0 y entra", () => {
    const r = queryFlights(rows, { filter: { maxLayoverMinutes: 90 } });
    expect(r.matched).toBe(3);
  });

  it("orden por campo con nulos al final y desempate estable", () => {
    const r = queryFlights(rows, { sort: { by: "departureTime", dir: "desc" } });
    expect(r.top.map((t) => t.departureTime)).toEqual(["23:00", "10:00", "06:00", "02:00"]);
    expect(r.sortedBy).toBe("departureTime desc");
  });

  it("agrupa por aerolínea y por vía (los directos van a 'directo')", () => {
    const byVia = queryFlights(rows, { groupBy: "via" });
    expect(byVia.groups?.map((g) => [g.key, g.count])).toEqual([
      ["COR", 1],
      ["MDZ", 1],
      ["directo", 2],
    ]);
    const byCarrier = queryFlights(rows, { groupBy: "carrier" });
    expect(byCarrier.groups?.find((g) => g.key === "AR")?.cheapestId).toBe(rows.find((r) => r.priceUsd === 100)?.id);
  });

  it("restricciones del pedido → filtro; las preferencias no filtran", () => {
    const f = filterFromRequirements([
      { id: "a", strength: "constraint", criterion: { kind: "maxStops", value: 0 } },
      { id: "b", strength: "constraint", criterion: { kind: "maxPriceUsd", value: 900, per: "person" } },
      { id: "c", strength: "preference", criterion: { kind: "checkedBag" } },
      { id: "d", strength: "constraint", criterion: { kind: "departureWeekdays", days: [1, 2] } },
    ]);
    expect(f).toEqual({ maxStops: 0, maxPriceUsd: 900, pricePer: "person", weekdays: [1, 2] });
  });
});
