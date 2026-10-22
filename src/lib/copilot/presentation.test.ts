import { describe, expect, it } from "vitest";
import { makeFlight, syntheticMonth } from "./fixtures";
import { stateWith } from "./eval/agent";
import { searchStateReducer } from "./state";
import { buildWhy, nearbySaving, optionRowOf, rankingsFromCalls, stepLabel } from "./presentation";
import { queryFlights } from "./query";
import { rowsOf } from "./state";

const month = () => stateWith([{ id: "s1", results: syntheticMonth("2027-01-01", 30, 4) }]);

describe("rankingsFromCalls (tarjetas)", () => {
  it("un ranking por consulta ordenada, con fuente, escalas y fecha; gana la última si se repite", () => {
    const s = month();
    const rows = rowsOf(s);
    const q = (by: string) => ({ name: "query_flights", args: { sort: { by } }, ok: true, output: queryFlights(rows, { sort: { by: by as "cheapest" }, limit: 5 }) });
    const r = rankingsFromCalls([q("cheapest"), q("shortestLayover"), q("cheapest")], s);
    expect(r.map((x) => x.key)).toEqual(["shortestLayover", "cheapest"]);
    expect(r[1].title).toBe("Más barato");
    expect(r[0].rows).toHaveLength(3);
    for (const row of r.flatMap((x) => x.rows)) {
      expect(row.source).toMatch(/bookable|reference/);
      expect(row.departureDate).toMatch(/^2027-01-/);
      expect(row.pricedAt).toBeTruthy();
      expect(row.layovers.length).toBe(row.stops);
    }
  });

  it("los resúmenes agrupados no son ranking; sin consultas, muestra lo que trajo la búsqueda", () => {
    const s = month();
    const rows = rowsOf(s);
    expect(rankingsFromCalls([{ name: "query_flights", args: { groupBy: "departureDate" }, ok: true, output: queryFlights(rows, { groupBy: "departureDate" }) }], s)).toEqual([]);
    const top = queryFlights(rows, { limit: 3 }).top;
    const r = rankingsFromCalls([{ name: "search_flights", args: {}, ok: true, output: { top } }], s);
    expect(r).toHaveLength(1);
    expect(r[0].key).toBe("search");
  });
});

describe("buildWhy (ver por qué)", () => {
  it("criterios cumplidos o no por opción citada, fuente de cada precio y supuestos sin confirmar", () => {
    let s = month();
    s = searchStateReducer(s, { type: "UPSERT_REQUIREMENT", requirement: { id: "r1", strength: "constraint", criterion: { kind: "maxStops", value: 0 } } });
    s = searchStateReducer(s, { type: "UPSERT_ASSUMPTION", assumption: { id: "a1", text: "1 adulto", confirmed: false } });
    s = searchStateReducer(s, { type: "UPSERT_ASSUMPTION", assumption: { id: "a2", text: "clase económica", confirmed: true } });
    const rows = rowsOf(s);
    const direct = rows.find((r) => r.stops === 0)!;
    const withStop = rows.find((r) => r.stops > 0)!;
    const why = buildWhy(s, [direct.id, withStop.id], ["Solo ida"])!;
    expect(why.criteria[0]).toMatchObject({ label: "sin escalas", met: [direct.id], failed: [withStop.id] });
    expect(why.prices.map((p) => p.source)).toEqual([direct.source, withStop.source]);
    expect(why.prices.every((p) => p.provider && p.at)).toBe(true);
    expect(why.assumptions).toEqual(["1 adulto", "Solo ida"]);
  });
});

describe("nearbySaving (iniciativa)", () => {
  const flights = [
    makeFlight({ date: "2027-01-10", priceUsd: 300, flightNumber: "1" }),
    makeFlight({ date: "2027-01-11", priceUsd: 240, flightNumber: "2" }),
    makeFlight({ date: "2027-01-12", priceUsd: 200, via: ["COR"], layovers: [60], flightNumber: "3" }),
    makeFlight({ date: "2027-01-15", priceUsd: 100, flightNumber: "4" }),
    makeFlight({ date: "2027-01-10", destination: "EZE", priceUsd: 280, flightNumber: "5" }),
  ];
  const s = stateWith([{ id: "s1", results: flights }]);
  const id = (fn: string) => rowsOf(s).find((r) => r.offerId.endsWith(`-${fn}`))!.id;

  it("propone ±1-2 días u otro aeropuerto, misma fuente, no más escalas, por encima del umbral", () => {
    const sv = nearbySaving(s, id("1"), 30)!;
    // El del 12 es más barato pero con escala; el del 15 está a 5 días.
    expect(sv).toMatchObject({ id: id("2"), deltaUsd: 60, reason: "saliendo el 11/01" });
  });

  it("no avisa por debajo del umbral", () => {
    expect(nearbySaving(s, id("1"), 61)).toBeNull();
  });

  it("otro aeropuerto el mismo día cuenta", () => {
    const only = stateWith([{ id: "s1", results: [flights[0], flights[4]] }]);
    const a = rowsOf(only).find((r) => r.destination === "AEP")!.id;
    expect(nearbySaving(only, a, 10)?.reason).toBe("llegando a EZE");
  });
});

describe("stepLabel (plan en vivo)", () => {
  it("dice qué hace cada paso en palabras de la vendedora", () => {
    expect(stepLabel("search_flights", { origins: ["TUC"], destinations: ["AEP", "EZE"], departureDates: ["2027-01-01", "2027-01-02"] })).toBe(
      "Buscar vuelos ITA + Google TUC → AEP·EZE · 2 fechas",
    );
    expect(stepLabel("search_flights", { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", sources: ["ignav"] })).toBe("Buscar vuelos Ignav EZE → MAD · 12/03");
    expect(stepLabel("price_calendar", { origin: "TUC", destination: "AEP", days: 30 })).toBe("Calendario ITA + Google TUC → AEP · 30 días");
    expect(stepLabel("confirm_bookable", { ids: ["a", "b"] })).toBe("Confirmar en Ignav 2 opciones");
    expect(stepLabel("query_flights", { sort: { by: "shortestLayover" } })).toBe("Consultar: escalas más cortas");
    expect(stepLabel("draft_quote_option", { tier: "comoda" })).toBe("Borrador: Cómoda");
  });
});

describe("twin (el mismo vuelo en la otra fuente)", () => {
  it("la referencia muestra su tarifa de Ignav y viceversa; otro vuelo no cuenta", () => {
    const spec = { date: "2027-03-15", origin: "EZE", destination: "MAD", depMin: 1300, carrier: "IB", flightNumber: "6844" };
    const s = stateWith([
      { id: "s1", results: [makeFlight({ ...spec, priceUsd: 900, provider: "itamx", bookable: false }), makeFlight({ ...spec, flightNumber: "6000", priceUsd: 700, provider: "itamx", bookable: false })] },
      { id: "s2", results: [makeFlight({ ...spec, priceUsd: 980, provider: "ignav" })] },
    ]);
    const [ref, other] = s.searches[0].rows.sort((a, b) => (b.priceUsd ?? 0) - (a.priceUsd ?? 0));
    const bookable = s.searches[1].rows[0];
    expect(optionRowOf(s, ref.id)?.twin).toMatchObject({ id: bookable.id, provider: "ignav", source: "bookable", priceUsd: 980 });
    expect(optionRowOf(s, bookable.id)?.twin).toMatchObject({ id: ref.id, provider: "itamx", source: "reference", priceUsd: 900 });
    expect(optionRowOf(s, other.id)?.twin).toBeNull();
  });
});
