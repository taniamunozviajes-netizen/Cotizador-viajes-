import { describe, expect, it } from "vitest";
import { flight, hotel, leg, NOW, PAX2, SEARCH } from "./fixtures";
import { itemFromFlight, itemFromHotel, itemManual } from "./items";
import {
  canReprice,
  flightRepriceBody,
  hotelRepriceBody,
  matchFlight,
  matchHotel,
  repriceOutcome,
} from "./reprice";

const QUERY = { ...SEARCH, destination: "Rio de Janeiro", countryCode: "BR" };
const F = itemFromFlight(flight(), { pax: PAX2, optionMarkup: 25, now: NOW });
const H = itemFromHotel(hotel(), { search: QUERY, optionMarkup: 25, now: NOW });
const LATER = "2026-09-14T12:00:00.000Z";

describe("matchFlight", () => {
  it("encuentra el mismo itinerario aunque cambie el id y el precio", () => {
    const same = flight({ id: "otro-id", price: 1300 });
    const other = flight({ id: "x", outbound: leg("EZE", "GIG", "2026-09-20", "G3") });
    expect(matchFlight(flight(), [other, same])?.id).toBe("otro-id");
  });

  it("otro horario u otra vuelta no es el mismo vuelo", () => {
    const otherReturn = flight({ id: "y", inbound: leg("GIG", "EZE", "2026-09-28") });
    expect(matchFlight(flight(), [otherReturn])).toBeNull();
  });

  it("prefiere el mismo proveedor", () => {
    const a = flight({ id: "a", provider: "liteapi" });
    const b = flight({ id: "b", provider: "ignav" });
    expect(matchFlight(flight(), [a, b])?.id).toBe("b");
  });
});

describe("matchHotel", () => {
  it("mismo id, o mismo hotel y habitación si rotó el id de tarifa", () => {
    const orig = hotel({ roomName: "Doble" });
    expect(matchHotel(orig, [hotel({ id: "h1" })])?.id).toBe("h1");
    expect(matchHotel(orig, [hotel({ id: "h9", roomName: "Doble" })])?.id).toBe("h9");
    expect(matchHotel(orig, [hotel({ id: "h9", roomName: "Suite" })])).toBeNull();
  });
});

describe("cuerpos de re-cotización", () => {
  it("vuelo: mismas fechas, pax y proveedor, sin flexibilidad", () => {
    expect(flightRepriceBody(F, PAX2)).toMatchObject({
      origins: "EZE",
      destinations: "GIG",
      departureDate: "2026-09-20",
      returnDate: "2026-09-27",
      flexOutDays: 0,
      adults: 2,
      providers: ["ignav"],
    });
  });

  it("hotel: la búsqueda original; sin destino guardado no se puede", () => {
    expect(hotelRepriceBody(H)).toEqual(QUERY);
    const old = itemFromHotel(hotel(), { search: SEARCH, optionMarkup: 25, now: NOW });
    expect(canReprice(old)).toBe(false);
    expect(canReprice(H)).toBe(true);
    expect(canReprice(F)).toBe(true);
    expect(canReprice(itemManual("transfer", "Traslado", 60, { pax: PAX2 }))).toBe(false);
    expect(canReprice(itemFromFlight(flight({ bookable: false }), { pax: PAX2, optionMarkup: 25 }))).toBe(false);
  });
});

describe("repriceOutcome", () => {
  const opts = { pax: PAX2, optionId: "opt-a", optionMarkup: 25, now: LATER };

  it("con match: neto nuevo, delta y fecha de precio", () => {
    const fresher = flight({
      priceBreakdown: { net: 1040, gross: 1300, markup: 260, markupPercent: 25, currency: "USD" },
      price: 1300,
      priceUsd: 1300,
      fetchedAt: LATER,
    });
    const r = repriceOutcome(F, fresher, opts);
    expect(r.found).toBe(true);
    expect(r.deltaUsd).toBe(48);
    expect(r.action).toMatchObject({ type: "REPRICE_ITEM", itemId: F.id, netUsd: 1040, status: "confirmed", pricedAt: LATER });
  });

  it("sin match: queda vencido con el precio anterior", () => {
    const r = repriceOutcome(H, null, opts);
    expect(r.found).toBe(false);
    expect(r.action).toMatchObject({ netUsd: H.netUsd, status: "stale" });
  });
});
