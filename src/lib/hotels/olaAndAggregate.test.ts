import { describe, expect, it } from "vitest";
import { dedupeHotelRates, normalizeHotelName, searchHotelsMulti } from "./aggregate";
import { buildOlaFlightDeepLink, buildOlaHotelDeepLink } from "./deeplinks";
import { applyFixedMarkup } from "./markup";
import { mapOlaHotelItems } from "./providers/ola";
import type { HotelProvider, HotelRate, HotelSearchParams } from "./types";

const PARAMS: HotelSearchParams = {
  destination: "Miami",
  countryCode: "US",
  checkIn: "2027-01-15",
  checkOut: "2027-01-22",
  guests: 2,
  currency: "USD",
  market: "AR",
};

describe("hoteles OLA + multi-proveedor", () => {
  it("applyFixedMarkup suma monto fijo en USD sobre el neto", () => {
    const b = applyFixedMarkup(1387.62, 250, "USD");
    expect(b).toEqual({
      net: 1387.62,
      markup: 250,
      gross: 1637.62,
      markupPercent: 18.02,
      currency: "USD",
    });
  });

  it("construye deep links Ver en OLA para hoteles y aéreos", () => {
    expect(
      buildOlaHotelDeepLink({
        destinationCode: 1038,
        checkIn: "2027-01-15",
        checkOut: "2027-01-22",
        guests: 2,
        hotelName: "Holiday Inn",
      }),
    ).toBe(
      "https://www.ola.com.ar/buscar/hoteles?des=1038&dte=2027-01-15.2027-01-22&pax=2&nme=Holiday%20Inn&sf=PRC&st=ASC",
    );

    expect(
      buildOlaFlightDeepLink({
        originCode: 281,
        destinationCode: 1038,
        departureDate: "2027-02-10",
        adults: 2,
        cabinClass: "business",
      }),
    ).toBe(
      "https://www.ola.com.ar/buscar/aereos?tpo=OW&des=281.1038&dte=2027-02-10&pax=2.0.0&cab=BUS&usd=1",
    );
  });

  it("mapOlaHotelItems separa neto, markup fijo, PVP OLA e impuestos (IVA, gasto, RG 5617)", () => {
    const mapped = mapOlaHotelItems(
      {
        destinationCode: 1038,
        hotels: [
          {
            id: "ola-h257566-0",
            hotelId: "ola-h257566",
            hotelName: "Holiday Inn Miami Beach - Oceanfront by IHG",
            stars: 3,
            zone: "Miami Beach",
            roomName: "Standard room",
            mealPlan: "Sólo alojamiento",
            currency: "USD",
            net: 1387.62,
            suggestedSale: 1613.51,
            taxes: {
              ivaAgency: 16.94,
              ivaPassenger: 64.38,
              managementFee: 21.07,
              totalPayableToOla: 1425.63,
              rg5617: 392.08,
              destinationTaxes: 255.36,
            },
            refundable: false,
            onRequest: true,
            supplier: "HotelBeds",
          },
        ],
      },
      PARAMS,
      250,
    );

    expect(mapped).toHaveLength(1);
    const h = mapped[0];
    expect(h.provider).toBe("ola");
    expect(h.price.net).toBe(1387.62);
    expect(h.price.markup).toBe(250);
    expect(h.price.gross).toBe(1637.62);
    expect(h.suggestedSale).toBe(1613.51);
    expect(h.taxes).toEqual({
      ivaAgency: 16.94,
      ivaPassenger: 64.38,
      managementFee: 21.07,
      totalPayableToProvider: 1425.63,
      rg5617: 392.08,
      destinationTaxes: 255.36,
    });
    expect(h.refundable).toBe(false);
    expect(h.onRequest).toBe(true);
    expect(h.supplier).toBe("HotelBeds");
    expect(h.bookingUrl).toContain("des=1038");
  });

  it("dedupeHotelRates unifica LiteAPI y OLA quedándose con la más barata y guardando alsoOffered", () => {
    expect(normalizeHotelName("Holiday Inn Miami Beach - Oceanfront by IHG")).toBe(
      normalizeHotelName("The Holiday Inn Miami Beach Oceanfront Hotel"),
    );

    const liteRate: HotelRate = {
      id: "lite-1",
      provider: "liteapi",
      hotelId: "lp1",
      hotelName: "Holiday Inn Miami Beach - Oceanfront",
      stars: 3,
      price: { net: 1500, gross: 1725, markup: 225, markupPercent: 15, currency: "USD" },
    };
    const olaRate: HotelRate = {
      id: "ola-1",
      provider: "ola",
      hotelId: "ola-h257566",
      hotelName: "Holiday Inn Miami Beach - Oceanfront by IHG",
      stars: 3,
      supplier: "HotelBeds",
      bookingUrl: "https://www.ola.com.ar/buscar/hoteles?des=1038",
      price: { net: 1387.62, gross: 1637.62, markup: 250, markupPercent: 18.02, currency: "USD" },
    };
    const otherHotel: HotelRate = {
      id: "lite-2",
      provider: "liteapi",
      hotelId: "lp2",
      hotelName: "Fontainebleau Miami Beach",
      stars: 5,
      price: { net: 2400, gross: 2760, markup: 360, markupPercent: 15, currency: "USD" },
    };

    const deduped = dedupeHotelRates([liteRate, olaRate, otherHotel]);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].provider).toBe("ola");
    expect(deduped[0].price.gross).toBe(1637.62);
    expect(deduped[0].alsoOffered).toEqual([
      {
        provider: "liteapi",
        net: 1500,
        gross: 1725,
        currency: "USD",
        bookingUrl: undefined,
        supplier: undefined,
      },
    ]);
  });

  it("searchHotelsMulti tolera caída de OLA sin bloquear LiteAPI y emite parciales", async () => {
    const fastLite: HotelProvider = {
      id: "liteapi",
      label: "LiteAPI",
      bookable: true,
      async searchRates() {
        return [
          {
            id: "l1",
            hotelId: "l1",
            hotelName: "Riu Plaza Miami Beach",
            price: { net: 1000, gross: 1150, markup: 150, markupPercent: 15, currency: "USD" },
          },
        ];
      },
    };
    const failingOla: HotelProvider = {
      id: "ola",
      label: "OLA Mayorista",
      bookable: true,
      async searchRates() {
        throw new Error("sidecar apagado");
      },
    };

    const partials: string[] = [];
    const res = await searchHotelsMulti(PARAMS, [fastLite, failingOla], {
      onPartial: ({ provider }) => partials.push(provider),
    });

    expect(res.rates).toHaveLength(1);
    expect(res.providersSucceeded).toEqual(["liteapi"]);
    expect(res.providersFailed).toHaveLength(1);
    expect(partials).toEqual(["liteapi"]);
  });
});
