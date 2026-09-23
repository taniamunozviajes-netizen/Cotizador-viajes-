import { describe, expect, it } from "vitest";
import { flight, hotel, NOW, PAX2, SEARCH } from "./fixtures";
import { itemFromFlight, itemFromHotel, itemManual } from "./items";
import { initialQuoteSessionV2, quoteReducerV2 } from "./reducer";
import { activeOption } from "./selectors";

const F1 = itemFromFlight(flight(), { pax: PAX2, optionMarkup: 25, now: NOW });
const F2 = itemFromFlight(flight({ id: "f2" }), { pax: PAX2, optionMarkup: 25, now: NOW });
const H1 = itemFromHotel(hotel(), { search: SEARCH, optionMarkup: 25, now: NOW });
const H2 = itemFromHotel(hotel({ id: "h2", hotelName: "Arena" }), {
  search: { checkIn: "2026-09-23", checkOut: "2026-09-27", guests: 2 },
  optionMarkup: 25,
});

describe("quoteReducerV2", () => {
  it("estado inicial: una opción A vacía con el markup de agencia", () => {
    const s = initialQuoteSessionV2(25);
    expect(s.schemaVersion).toBe(2);
    expect(s.options).toHaveLength(1);
    expect(s.options[0]).toMatchObject({ label: "A", markupPercent: 25, rounding: 0, items: [] });
    expect(s.activeOptionId).toBe(s.options[0].id);
  });

  it("un vuelo reemplaza al vuelo existente; los hoteles se ordenan por fecha", () => {
    let s = initialQuoteSessionV2();
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H1, mode: "append" });
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: F1 });
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: F2 });
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H2 });
    expect(activeOption(s).items.map((i) => i.id)).toEqual(["flight:f2", "hotel:h1", "hotel:h2"]);
  });

  it("replace-kind para hoteles (elegir otro hotel en el flujo simple)", () => {
    let s = initialQuoteSessionV2();
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H1 });
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H2, mode: "replace-kind" });
    expect(activeOption(s).items.map((i) => i.id)).toEqual(["hotel:h2"]);
  });

  it("agregar dos veces el mismo ítem no lo duplica", () => {
    let s = initialQuoteSessionV2();
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H1 });
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H1 });
    expect(activeOption(s).items).toHaveLength(1);
  });

  it("quitar y restaurar vuelve al mismo índice (deshacer)", () => {
    let s = initialQuoteSessionV2();
    const T = itemManual("transfer", "Traslado", 60, { pax: PAX2, id: "t1" });
    for (const item of [F1, H1, T]) s = quoteReducerV2(s, { type: "ADD_ITEM", item, mode: "append" });
    const optionId = s.activeOptionId;
    s = quoteReducerV2(s, { type: "REMOVE_ITEM", itemId: "hotel:h1" });
    expect(activeOption(s).items.map((i) => i.id)).toEqual(["flight:f1", "t1"]);
    s = quoteReducerV2(s, { type: "RESTORE_ITEM", item: H1, optionId, index: 1 });
    expect(activeOption(s).items.map((i) => i.id)).toEqual(["flight:f1", "hotel:h1", "t1"]);
  });

  it("REMOVE_KIND quita el vuelo (deseleccionar)", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_ITEM", item: F1 });
    s = quoteReducerV2(s, { type: "REMOVE_KIND", kind: "flight" });
    expect(activeOption(s).items).toEqual([]);
  });

  it("ADD_OPTION duplica la activa como B y la activa; los ítems son copias", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_ITEM", item: F1 });
    s = quoteReducerV2(s, { type: "ADD_OPTION" });
    expect(s.options.map((o) => o.label)).toEqual(["A", "B"]);
    expect(s.activeOptionId).toBe(s.options[1].id);
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: H1 });
    expect(s.options[0].items).toHaveLength(1);
    expect(s.options[1].items).toHaveLength(2);
  });

  it("REMOVE_OPTION nunca deja cero opciones y reubica la activa", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_OPTION" });
    const b = s.activeOptionId;
    s = quoteReducerV2(s, { type: "REMOVE_OPTION", optionId: b });
    expect(s.options).toHaveLength(1);
    expect(s.activeOptionId).toBe(s.options[0].id);
    const again = quoteReducerV2(s, { type: "REMOVE_OPTION", optionId: s.options[0].id });
    expect(again).toBe(s);
  });

  it("ADD_OPTION tras borrar B no choca ids", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_OPTION" }); // A, B
    s = quoteReducerV2(s, { type: "ADD_OPTION" }); // C
    s = quoteReducerV2(s, { type: "REMOVE_OPTION", optionId: s.options[1].id }); // A, C
    s = quoteReducerV2(s, { type: "ADD_OPTION" }); // B otra vez
    expect(new Set(s.options.map((o) => o.id)).size).toBe(3);
    expect(s.options.map((o) => o.label)).toEqual(["A", "C", "B"]);
  });

  it("acciones sobre una opción no activa con optionId", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_OPTION" });
    const a = s.options[0].id;
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: F1, optionId: a });
    expect(s.options[0].items).toHaveLength(1);
    expect(s.options[1].items).toHaveLength(0);
  });

  it("SET_INTENT mergea; SET_CLIENT_MODE; RESET conserva el markup", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(25), {
      type: "SET_INTENT",
      intent: { route: { origins: ["EZE"], destinations: ["GIG"] } },
    });
    s = quoteReducerV2(s, { type: "SET_INTENT", intent: { nightsRange: { min: 7, max: 10 } } });
    expect(s.intent.route?.destinations).toEqual(["GIG"]);
    s = quoteReducerV2(s, { type: "SET_CLIENT_MODE", on: true });
    expect(s.clientMode).toBe(true);
    s = quoteReducerV2(s, { type: "SET_OPTION_MARKUP", percent: 30 });
    s = quoteReducerV2(s, { type: "RESET" });
    expect(s.options[0].markupPercent).toBe(30);
    expect(s.intent).toEqual({});
  });

  it("REPRICE_ITEM actualiza neto, fecha y status", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_ITEM", item: F1 });
    s = quoteReducerV2(s, { type: "REPRICE_ITEM", itemId: F1.id, netUsd: 1000, pricedAt: NOW, status: "stale" });
    expect(activeOption(s).items[0]).toMatchObject({ netUsd: 1000, status: "stale" });
  });
});

describe("quoteReducerV2 · F5", () => {
  it("UPDATE_ITEM edita título y neto (sin negativos ni título vacío)", () => {
    const t = itemManual("transfer", "Traslado", 60, { pax: PAX2, id: "t1" });
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_ITEM", item: t });
    s = quoteReducerV2(s, { type: "UPDATE_ITEM", itemId: "t1", patch: { netUsd: 80.456, title: "  " } });
    expect(activeOption(s).items[0]).toMatchObject({ title: "Traslado", netUsd: 80.46 });
    s = quoteReducerV2(s, { type: "UPDATE_ITEM", itemId: "t1", patch: { netUsd: -5, title: "Privado" } });
    expect(activeOption(s).items[0]).toMatchObject({ title: "Privado", netUsd: 0 });
  });

  it("SET_OPTION_TEXT y SET_VALID_UNTIL", () => {
    let s = quoteReducerV2(initialQuoteSessionV2(), { type: "SET_OPTION_TEXT", includes: "Vuelos" });
    expect(activeOption(s)).toMatchObject({ includes: "Vuelos" });
    expect(activeOption(s).excludes).toBeUndefined();
    s = quoteReducerV2(s, { type: "SET_VALID_UNTIL", date: "2026-09-20" });
    expect(s.validUntil).toBe("2026-09-20");
    s = quoteReducerV2(s, { type: "SET_VALID_UNTIL", date: "" });
    expect(s.validUntil).toBeUndefined();
  });
});

describe("quoteReducerV2 · F6 barandas de seguridad para tripStructure", () => {
  // ponytail: fixture de estructura mínima para probar la guarda del reducer.
  type FakeTripStructure = import("@/lib/flights/tripStructure").TripStructure;

  function fakeStructure(overrides: Partial<FakeTripStructure> = {}): FakeTripStructure {
    return {
      id: "ts-test",
      kind: "one-way-combo",
      legs: [],
      totalUsd: 800,
      conditions: {
        bags: { carryOn: 1, checked: 1 },
        selfTransfer: false,
        tickets: 2,
        carriers: ["AA"],
      },
      risks: [],
      sellable: true,
      savingUsd: null,
      ...overrides,
    };
  }

  function itemConStructure(structure: FakeTripStructure) {
    return {
      ...F1,
      id: "flight:combo",
      ref: {
        ...F1.ref,
        tripStructure: structure,
      },
    };
  }

  it("rechaza ADD_ITEM si la estructura tiene riesgo high y no viene ackRisks", () => {
    const s = initialQuoteSessionV2();
    const item = itemConStructure(
      fakeStructure({
        risks: [{ code: "separate-tickets", message: "Dos tickets separados", severity: "high" }],
        sellable: true,
      }),
    );

    const res = quoteReducerV2(s, { type: "ADD_ITEM", item });

    expect(res).toBe(s);
    expect(activeOption(res).items).toHaveLength(0);
  });

  it("acepta el mismo ADD_ITEM con riesgo high si viene con ackRisks: true", () => {
    const s = initialQuoteSessionV2();
    const item = itemConStructure(
      fakeStructure({
        risks: [{ code: "separate-tickets", message: "Dos tickets separados", severity: "high" }],
        sellable: true,
      }),
    );

    const res = quoteReducerV2(s, { type: "ADD_ITEM", item, ackRisks: true });

    expect(activeOption(res).items).toHaveLength(1);
    expect(activeOption(res).items[0].id).toBe("flight:combo");
  });

  it("rechaza ADD_ITEM si la estructura no es vendible (sellable: false), aunque no tenga riesgos high", () => {
    const s = initialQuoteSessionV2();
    const item = itemConStructure(
      fakeStructure({
        risks: [{ code: "baggage-recheck", message: "Re-despacho", severity: "warn" }],
        sellable: false,
      }),
    );

    const res = quoteReducerV2(s, { type: "ADD_ITEM", item });

    expect(res).toBe(s);
    expect(activeOption(res).items).toHaveLength(0);
  });

  it("un ADD_ITEM normal sin tripStructure entra siempre sin necesidad de ack", () => {
    const s = initialQuoteSessionV2();

    const res = quoteReducerV2(s, { type: "ADD_ITEM", item: F1 });

    expect(activeOption(res).items).toHaveLength(1);
    expect(activeOption(res).items[0].id).toBe(F1.id);
  });

  it("un ADD_ITEM con tripStructure vendible y solo riesgos warn/info entra sin ack", () => {
    const s = initialQuoteSessionV2();
    const item = itemConStructure(
      fakeStructure({
        risks: [
          { code: "baggage-recheck", message: "Re-despacho", severity: "warn" },
          { code: "alt-market-payment", message: "Moneda de emisión", severity: "info" },
        ],
        sellable: true,
      }),
    );

    const res = quoteReducerV2(s, { type: "ADD_ITEM", item });

    expect(activeOption(res).items).toHaveLength(1);
    expect(activeOption(res).items[0].id).toBe("flight:combo");
  });
});

