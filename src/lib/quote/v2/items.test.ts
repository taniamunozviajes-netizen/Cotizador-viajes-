import { describe, expect, it } from "vitest";
import { flight, hotel, NOW, PAX2, SEARCH } from "./fixtures";
import { itemFromFlight, itemFromHotel, itemManual, payingPax, shortDay } from "./items";

describe("itemFromFlight", () => {
  it("toma el neto del desglose y no pone override si el markup coincide", () => {
    const i = itemFromFlight(flight(), { pax: PAX2, optionMarkup: 25, now: NOW });
    expect(i.id).toBe("flight:f1");
    expect(i.netUsd).toBe(992);
    expect(i.markupPercent).toBeUndefined();
    expect(i.pricedPax).toBe(2);
    expect(i.status).toBe("confirmed");
    expect(i.startDate).toBe("2026-09-20");
    expect(i.endDate).toBe("2026-09-27");
    expect(i.title).toBe("EZE → GIG · LA");
    expect(i.meta).toBe("20 sep – 27 sep · directo · ida y vuelta");
  });

  it("guarda override cuando el markup horneado difiere del de la opción", () => {
    const i = itemFromFlight(flight(), { pax: PAX2, optionMarkup: 30, now: NOW });
    expect(i.markupPercent).toBe(25);
  });

  it("sin desglose en un vendible: neto = precio mostrado y override 0", () => {
    const i = itemFromFlight(flight({ priceBreakdown: undefined }), { pax: PAX2, optionMarkup: 25 });
    expect(i.netUsd).toBe(1240);
    expect(i.markupPercent).toBe(0);
  });

  it("precio de referencia: status reference, sin override", () => {
    const i = itemFromFlight(
      flight({ bookable: false, kind: "reference", priceBreakdown: undefined, price: 1100, priceUsd: 1100 }),
      { pax: PAX2, optionMarkup: 25 },
    );
    expect(i.status).toBe("reference");
    expect(i.markupPercent).toBeUndefined();
    expect(i.netUsd).toBe(1100);
  });

  it("convierte a USD con la tasa del server", () => {
    const i = itemFromFlight(
      flight({
        currency: "BRL",
        price: 6000,
        priceBreakdown: { net: 4800, gross: 6000, markup: 1200, markupPercent: 25, currency: "BRL" },
        fxRate: 0.2,
        priceUsd: 1200,
      }),
      { pax: PAX2, optionMarkup: 25 },
    );
    expect(i.netUsd).toBe(960);
    expect(i.currencyNote).toBeUndefined();
  });

  it("sin tasa posible avisa y no inventa conversión", () => {
    const i = itemFromFlight(
      flight({ currency: "ARS", fxRate: null, priceUsd: null }),
      { pax: PAX2, optionMarkup: 25 },
    );
    expect(i.currencyNote).toMatch(/ARS/);
  });

  it("propaga tripStructure en ref cuando se pasa en opciones", () => {
    const f = flight();
    const mockStructure = {
      id: "rt:test",
      kind: "round-trip" as const,
      legs: [{ role: "round-trip", offer: f, verified: true, priceUsd: 1240 }],
      totalUsd: 1240,
      conditions: { bags: { carryOn: 1, checked: 1 }, selfTransfer: false, tickets: 1, carriers: ["LA"] },
      risks: [],
      sellable: true,
      savingUsd: 0,
    };
    const i = itemFromFlight(f, { pax: PAX2, optionMarkup: 25, tripStructure: mockStructure });
    expect(i.ref?.tripStructure).toBe(mockStructure);
    expect(i.ref?.flight).toBe(f);
  });
});

describe("itemFromHotel", () => {
  it("usa neto y fechas de la búsqueda", () => {
    const i = itemFromHotel(hotel(), { search: SEARCH, optionMarkup: 25, now: NOW });
    expect(i.id).toBe("hotel:h1");
    expect(i.netUsd).toBe(776);
    expect(i.markupPercent).toBeUndefined();
    expect(i.startDate).toBe("2026-09-20");
    expect(i.meta).toBe("20 sep – 27 sep · 7 noches · 2 huéspedes");
    expect(i.pricedPax).toBe(2);
  });
});

describe("helpers", () => {
  it("payingPax excluye infantes en brazos y nunca es 0", () => {
    expect(payingPax({ adults: 2, children: 1, infantsInSeat: 1, infantsOnLap: 1 })).toBe(4);
    expect(payingPax({ adults: 0, children: 0, infantsInSeat: 0, infantsOnLap: 0 })).toBe(1);
  });

  it("shortDay", () => {
    expect(shortDay("2026-10-05")).toBe("5 oct");
  });

  it("itemManual", () => {
    const i = itemManual("transfer", "Traslado GIG → hotel", 60, { pax: PAX2, id: "t1", now: NOW });
    expect(i).toMatchObject({ id: "t1", kind: "transfer", netUsd: 60, source: "manual", pricedPax: 2 });
  });
});
