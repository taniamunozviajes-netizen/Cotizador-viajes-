import { describe, expect, it } from "vitest";
import {
  EMPTY_SEARCH_STATE,
  MAX_OFFERS_PER_SEARCH,
  MAX_SEARCHES,
  MAX_SHOWN,
  buildSearchRecord,
  findOffer,
  findRow,
  rowsOf,
  sanitizeSearchState,
  searchStateReducer,
  type QuoteSearchState,
} from "./state";
import { makeFlight, syntheticMonth } from "./fixtures";
import { stableItineraryId } from "@/lib/flights/itinerary";

const AT = "2026-10-20T12:00:00.000Z";

function withSearch(s: QuoteSearchState, id: string, results = syntheticMonth("2027-01-01", 2, 5), costUsd = 0.01) {
  return searchStateReducer(s, { type: "ADD_SEARCH", search: buildSearchRecord({ id, tool: "search_flights", params: {}, at: AT, costUsd, results }) });
}

describe("registro de búsqueda (dataset)", () => {
  it("normaliza cada resultado a una fila con id estable, fuente y día de semana", () => {
    const ref = makeFlight({ date: "2027-01-04", provider: "itamx", priceUsd: 150 });
    const book = makeFlight({ date: "2027-01-04", priceUsd: 180, via: ["COR"], layovers: [95], depMin: 500 });
    const rec = buildSearchRecord({ id: "s1", tool: "search_flights", params: { a: 1 }, at: AT, costUsd: 0.002, results: [ref, book] });
    expect(rec.rows).toHaveLength(2);
    const [cheap, conn] = rec.rows;
    expect(cheap).toMatchObject({ id: stableItineraryId(ref), source: "reference", provider: "itamx", weekday: 1, searchId: "s1" });
    expect(conn).toMatchObject({ source: "bookable", stops: 1, longestLayoverMinutes: 95, layovers: [{ airport: "COR", minutes: 95, leg: "outbound" }] });
    expect(rec.sources.sort()).toEqual(["ignav", "itamx"]);
    expect(rec.offers[conn.id]).toBe(book);
  });

  it("un mismo producto repetido queda una vez, con el precio más bajo", () => {
    const a = makeFlight({ date: "2027-01-04", priceUsd: 300 });
    const b = { ...a, id: "otro-token", price: 250, priceUsd: 250 };
    const rec = buildSearchRecord({ id: "s1", tool: "search_flights", params: {}, at: AT, costUsd: 0, results: [a, b] });
    expect(rec.rows).toHaveLength(1);
    expect(rec.rows[0].priceUsd).toBe(250);
  });

  it("guarda solo las ofertas crudas más relevantes", () => {
    const rec = buildSearchRecord({ id: "s1", tool: "search_flights", params: {}, at: AT, costUsd: 0, results: syntheticMonth("2027-01-01", 30, 40) });
    expect(rec.rows.length).toBeGreaterThan(1000);
    expect(Object.keys(rec.offers).length).toBeLessThanOrEqual(MAX_OFFERS_PER_SEARCH);
    // La más barata siempre está.
    expect(rec.offers[rec.rows[0].id]).toBeDefined();
  });
});

describe("reducer", () => {
  it("ADD_SEARCH suma el costo al gasto del pedido y respeta el tope de búsquedas", () => {
    let s = EMPTY_SEARCH_STATE;
    for (let i = 0; i < MAX_SEARCHES + 3; i++) s = withSearch(s, `s${i}`, [], 0.002);
    expect(s.searches).toHaveLength(MAX_SEARCHES);
    expect(s.searches[0].id).toBe("s3");
    expect(s.budgetSpentUsd).toBeCloseTo(0.002 * (MAX_SEARCHES + 3), 6);
  });

  it("supuestos y requisitos se insertan o reemplazan por id", () => {
    let s = searchStateReducer(EMPTY_SEARCH_STATE, { type: "UPSERT_ASSUMPTION", assumption: { id: "a1", text: "2 adultos", confirmed: false } });
    s = searchStateReducer(s, { type: "UPSERT_ASSUMPTION", assumption: { id: "a1", text: "2 adultos", confirmed: true } });
    s = searchStateReducer(s, { type: "UPSERT_REQUIREMENT", requirement: { id: "r1", strength: "constraint", criterion: { kind: "maxStops", value: 1 } } });
    s = searchStateReducer(s, { type: "UPSERT_REQUIREMENT", requirement: { id: "r2", strength: "preference", criterion: { kind: "checkedBag" } } });
    s = searchStateReducer(s, { type: "REMOVE_REQUIREMENT", id: "r1" });
    expect(s.intent.assumptions).toEqual([{ id: "a1", text: "2 adultos", confirmed: true }]);
    expect(s.intent.requirements.map((r) => r.id)).toEqual(["r2"]);
  });

  it("filas: la misma id en dos búsquedas cuenta una vez (gana la más reciente)", () => {
    const f = makeFlight({ date: "2027-01-04", priceUsd: 300 });
    let s = withSearch(EMPTY_SEARCH_STATE, "s1", [f]);
    s = withSearch(s, "s2", [{ ...f, price: 280, priceUsd: 280 }]);
    expect(rowsOf(s)).toHaveLength(1);
    expect(findRow(s, stableItineraryId(f))?.priceUsd).toBe(280);
    expect(rowsOf(s, ["s1"])[0].priceUsd).toBe(300);
    // La oferta se encuentra por id estable o por el id del proveedor.
    expect(findOffer(s, stableItineraryId(f))?.priceUsd).toBe(280);
    expect(findOffer(s, f.id)).toBeDefined();
  });
});

describe("saneo de lo persistido", () => {
  it("ida y vuelta por JSON conserva el estado", () => {
    let s = withSearch(EMPTY_SEARCH_STATE, "s1");
    s = searchStateReducer(s, { type: "SET_FOCUS", focus: { panel: "flights", searchId: "s1", itineraryIds: ["x"] } });
    s = searchStateReducer(s, { type: "ADD_DECISION", decision: { id: "d1", at: AT, by: "user", text: "Descartar LATAM", itineraryIds: ["x"] } });
    s = searchStateReducer(s, {
      type: "UPSERT_REQUIREMENT",
      requirement: { id: "r1", strength: "constraint", criterion: { kind: "maxPriceUsd", value: 1500, per: "person" }, text: "hasta 1500 por persona" },
    });
    const back = sanitizeSearchState(JSON.parse(JSON.stringify(s)));
    expect(back).toEqual(JSON.parse(JSON.stringify(s)));
  });

  it("datos viejos o rotos: descarta lo inválido sin romper", () => {
    expect(sanitizeSearchState(undefined)).toBeUndefined();
    expect(sanitizeSearchState("x")).toBeUndefined();
    const s = sanitizeSearchState({
      intent: {
        assumptions: [{ id: "a", text: "ok" }, { text: "sin id" }],
        requirements: [{ id: "r", criterion: { kind: "maxStops", value: 0 } }, { id: "r2", criterion: { kind: "inventado" } }],
      },
      searches: [
        { id: "s1", tool: "search_flights", at: AT, rows: [{ id: "f1", departureDate: "2027-01-04", priceUsd: "caro" }, { nada: 1 }], costUsd: -5 },
        { id: "s2", tool: "borrar_todo", at: AT },
      ],
      focus: { panel: "cualquiera" },
      budgetSpentUsd: "mucho",
    });
    expect(s?.intent.assumptions).toEqual([{ id: "a", text: "ok", field: undefined, confirmed: false }]);
    // Sin fuerza declarada, un requisito viejo cuenta como restricción.
    expect(s?.intent.requirements).toEqual([{ id: "r", strength: "constraint", criterion: { kind: "maxStops", value: 0 }, text: undefined }]);
    expect(s?.searches.map((x) => x.id)).toEqual(["s1"]);
    // Sin fuente declarada, la fila es referencia (no se vende).
    expect(s?.searches[0].rows).toHaveLength(1);
    expect(s?.searches[0].rows[0]).toMatchObject({ priceUsd: null, source: "reference", weekday: 1 });
    expect(s?.searches[0].costUsd).toBe(0);
    expect(s?.focus.panel).toBeUndefined();
    expect(s?.budgetSpentUsd).toBe(0);
  });
});

describe("lo último mostrado (ajuste 1)", () => {
  const item = (id: string, totalUsd: number) => ({ id, label: id, totalUsd, perPersonUsd: totalUsd / 2, pax: 2, source: "bookable" as const, searchId: "s1", at: "2026-10-20T15:00:00.000Z" });

  it("RECORD_SHOWN pone lo nuevo primero, reemplaza el mismo id y respeta el tope", () => {
    let s: QuoteSearchState = EMPTY_SEARCH_STATE;
    s = searchStateReducer(s, { type: "RECORD_SHOWN", items: Array.from({ length: MAX_SHOWN }, (_, i) => item(`a${i}`, 1000 + i)) });
    s = searchStateReducer(s, { type: "RECORD_SHOWN", items: [item("a5", 1500), item("b", 900)] });
    expect(s.shown).toHaveLength(MAX_SHOWN);
    expect(s.shown!.slice(0, 2).map((x) => [x.id, x.totalUsd])).toEqual([["a5", 1500], ["b", 900]]);
    expect(s.shown!.filter((x) => x.id === "a5")).toHaveLength(1);
  });

  it("se sanea al leer lo persistido", () => {
    const s = sanitizeSearchState({ ...EMPTY_SEARCH_STATE, shown: [item("x", 800), { id: 3 }, { id: "y", totalUsd: "caro", source: "otro", pax: 0, verified: "quizás" }] });
    expect(s?.shown).toEqual([item("x", 800), { id: "y", label: "", totalUsd: null, perPersonUsd: null, pax: 1, source: "reference", searchId: "", at: "" }]);
    expect(sanitizeSearchState(EMPTY_SEARCH_STATE)?.shown).toBeUndefined();
  });
});

describe("actividad del copiloto en el estado", () => {
  const run = (status: "running" | "done") => ({
    id: "run1",
    at: "2026-10-22T15:00:00.000Z",
    request: "TUC a BUE en enero",
    status,
    understood: { trip: ["TUC → AEP/EZE"], assumptions: [], requirements: [] },
    steps: [{ id: "c1", tool: "price_calendar", label: "Calendario", params: [], status, at: "2026-10-22T15:00:00.000Z", ms: null, estimateUsd: 0, costUsd: 0 }],
  });
  it("UPSERT por id; REPLACE (el estado del server, sin actividad) la conserva; lo persistido 'en curso' queda detenido", () => {
    let s = searchStateReducer(EMPTY_SEARCH_STATE, { type: "UPSERT_ACTIVITY", activity: run("running") as never });
    s = searchStateReducer(s, { type: "UPSERT_ACTIVITY", activity: run("done") as never });
    expect(s.activity).toHaveLength(1);
    expect(s.activity?.[0].status).toBe("done");
    const replaced = searchStateReducer(s, { type: "REPLACE", state: { ...EMPTY_SEARCH_STATE, budgetSpentUsd: 0.01 } });
    expect(replaced.activity?.[0].id).toBe("run1");
    const loaded = sanitizeSearchState({ ...EMPTY_SEARCH_STATE, activity: [run("running")] });
    expect(loaded?.activity?.[0].status).toBe("stopped");
    expect(loaded?.activity?.[0].steps[0].status).toBe("error");
  });
});
