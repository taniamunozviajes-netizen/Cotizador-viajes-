import { describe, expect, it } from "vitest";
import { initialQuoteSession, quoteReducer } from "../session";
import { flight, hotel, NOW, SEARCH } from "./fixtures";
import { migrateSession } from "./migrate";
import { initialQuoteSessionV2, quoteReducerV2 } from "./reducer";
import { activeOption, optionTotals } from "./selectors";

describe("hilo del copiloto", () => {
  it("se conserva saneado y una sesión sin hilo sigue siendo válida", () => {
    const base = initialQuoteSessionV2();
    const withThread = {
      ...base,
      thread: { entries: [{ id: "m1", at: "2026-09-14T10:00:00.000Z", type: "message", role: "user", text: "Río en octubre" }, { bad: true }] },
    };
    expect(migrateSession(withThread).thread?.entries).toHaveLength(1);
    expect(migrateSession(base).thread).toBeUndefined();
  });
});

describe("migrateSession", () => {
  it("v1 con vuelo + hotel → opción A con dos ítems y el mismo total", () => {
    let v1 = initialQuoteSession(25);
    v1 = quoteReducer(v1, {
      type: "SET_INTENT",
      intent: { passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 } },
    });
    v1 = quoteReducer(v1, { type: "SELECT_FLIGHT", flight: flight() });
    v1 = quoteReducer(v1, { type: "SET_HOTEL_SEARCH", search: SEARCH });
    v1 = quoteReducer(v1, { type: "SELECT_HOTEL", hotel: hotel() });

    const v2 = migrateSession(JSON.parse(JSON.stringify(v1)), 25, NOW);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.pax.adults).toBe(2);
    expect(v2.hotelSearch).toEqual(SEARCH);
    const o = activeOption(v2);
    expect(o.items.map((i) => i.kind)).toEqual(["flight", "hotel"]);
    expect(optionTotals(o).totalUsd).toBe(v1.selection.package?.totalUsd);
  });

  it("v1 vacía conserva markup e intent", () => {
    const v1 = initialQuoteSession(30);
    v1.intent = { route: { origins: ["EZE"], destinations: ["MAD"] } };
    const v2 = migrateSession(v1);
    expect(v2.options[0].markupPercent).toBe(30);
    expect(v2.options[0].items).toEqual([]);
    expect(v2.intent.route?.destinations).toEqual(["MAD"]);
  });

  it("basura → sesión vacía, nunca tira", () => {
    for (const raw of [null, undefined, 42, "x", [], { foo: 1 }]) {
      expect(migrateSession(raw, 25).options[0].items).toEqual([]);
    }
  });

  it("v1 con vuelo de forma rota descarta el vuelo", () => {
    const v2 = migrateSession({ selection: { flight: { price: 1 }, hotel: null }, commercial: { markupPercent: 25 } });
    expect(v2.options[0].items).toEqual([]);
  });

  it("v2 válida pasa igual (idempotente)", () => {
    let s = initialQuoteSessionV2(25);
    s = quoteReducerV2(s, { type: "ADD_OPTION" });
    s = quoteReducerV2(s, { type: "SET_ROUNDING", rounding: 5 });
    const round = migrateSession(JSON.parse(JSON.stringify(s)));
    expect(round).toEqual(JSON.parse(JSON.stringify(s)));
    expect(migrateSession(round)).toEqual(round);
  });

  it("v2 con activeOptionId inexistente y opciones vacías se repara", () => {
    const fixed = migrateSession({ schemaVersion: 2, options: [], activeOptionId: "zzz" }, 20);
    expect(fixed.options).toHaveLength(1);
    expect(fixed.options[0].markupPercent).toBe(20);
    const fixed2 = migrateSession({
      schemaVersion: 2,
      options: [{ id: "opt-a", label: "A", items: [], markupPercent: 25, rounding: 7 }],
      activeOptionId: "zzz",
    });
    expect(fixed2.activeOptionId).toBe("opt-a");
    expect(fixed2.options[0].rounding).toBe(0);
  });
});
