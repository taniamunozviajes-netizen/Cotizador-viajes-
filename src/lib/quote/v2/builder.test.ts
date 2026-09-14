import { describe, expect, it } from "vitest";
import { flight, hotel, NOW, PAX2, SEARCH } from "./fixtures";
import { itemFromFlight, itemFromHotel, itemManual } from "./items";
import { ageLabel, hasSaveableContent, oldestPricedAt, paxLabel, saveFingerprint, suggestedSlots } from "./builder";
import { initialQuoteSessionV2, newOption, quoteReducerV2 } from "./reducer";

const F = itemFromFlight(flight(), { pax: PAX2, optionMarkup: 25, now: NOW });
const H = itemFromHotel(hotel(), { search: SEARCH, optionMarkup: 25, now: NOW });

describe("suggestedSlots", () => {
  it("sin vuelo no sugiere nada", () => {
    expect(suggestedSlots({ ...newOption("A", 25), items: [H] })).toEqual([]);
  });

  it("con vuelo y hotel sugiere traslado al hotel y asistencia por los días del viaje", () => {
    const slots = suggestedSlots({ ...newOption("A", 25), items: [F, H] });
    expect(slots).toEqual([
      { kind: "transfer", title: "Traslados GIG ⇄ Windsor Copa", meta: "ida y vuelta" },
      { kind: "insurance", title: "Asistencia al viajero", meta: "8 días" },
    ]);
  });

  it("no sugiere lo que ya está cargado", () => {
    const t = itemManual("transfer", "Traslado", 60, { pax: PAX2 });
    const slots = suggestedSlots({ ...newOption("A", 25), items: [F, t] });
    expect(slots.map((s) => s.kind)).toEqual(["insurance"]);
  });
});

describe("paxLabel", () => {
  it("nombra por tipo y junta infantes", () => {
    expect(paxLabel(PAX2)).toBe("2 adultos");
    expect(paxLabel({ adults: 1, children: 1, infantsInSeat: 1, infantsOnLap: 1 })).toBe("1 adulto · 1 niño · 2 infantes");
  });
});

describe("antigüedad del precio", () => {
  it("rótulos relativos", () => {
    const now = Date.parse(NOW);
    expect(ageLabel(NOW, now)).toBe("recién");
    expect(ageLabel("2026-09-13T11:48:00.000Z", now)).toBe("hace 12 min");
    expect(ageLabel("2026-09-13T09:00:00.000Z", now)).toBe("hace 3 h");
    expect(ageLabel("2026-09-11T12:00:00.000Z", now)).toBe("hace 2 días");
  });

  it("el precio más viejo de la opción", () => {
    const old = { ...H, pricedAt: "2026-09-12T08:00:00.000Z" };
    expect(oldestPricedAt({ ...newOption("A", 25), items: [F, old] })).toBe(old.pricedAt);
    expect(oldestPricedAt(newOption("A", 25))).toBeNull();
  });
});

describe("autoguardado", () => {
  it("guarda solo si hay ítems o un destino", () => {
    const s = initialQuoteSessionV2();
    expect(hasSaveableContent(s)).toBe(false);
    expect(hasSaveableContent({ ...s, intent: { route: { origins: ["EZE"], destinations: ["GIG"] } } })).toBe(true);
    expect(hasSaveableContent(quoteReducerV2(s, { type: "ADD_ITEM", item: F }))).toBe(true);
  });

  it("el modo cliente no cambia la huella; un ítem sí", () => {
    const s = initialQuoteSessionV2();
    expect(saveFingerprint({ ...s, clientMode: true })).toBe(saveFingerprint(s));
    expect(saveFingerprint(quoteReducerV2(s, { type: "ADD_ITEM", item: F }))).not.toBe(saveFingerprint(s));
  });
});
