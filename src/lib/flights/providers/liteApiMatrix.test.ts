import { describe, expect, it } from "vitest";
import { mapLiteApiMatrixRows } from "./liteApiMatrix";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-10-15",
  returnDate: "2026-10-22",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

describe("mapLiteApiMatrixRows", () => {
  it("extrae las celdas con precio del envelope { data: [{ cells }] }", () => {
    const raw = {
      data: [
        {
          baseOutboundDate: "2026-10-15",
          baseReturnDate: "2026-10-22",
          cells: [
            { outboundDate: "2026-10-15", returnDate: "2026-10-22", price: 653.4, currency: "USD", success: true, cached: false },
            { outboundDate: "2026-10-14", returnDate: "2026-10-21", price: 610, currency: "USD", success: true, cached: true },
          ],
        },
      ],
    };
    const rows = mapLiteApiMatrixRows(raw, params);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ outboundDate: "2026-10-15", returnDate: "2026-10-22", price: 653.4, currency: "USD" });
  });

  it("descarta celdas sin precio, precio 0/negativo o sin fechas", () => {
    const raw = {
      data: [
        {
          cells: [
            { outboundDate: "2026-10-15", returnDate: "2026-10-22", price: null },
            { outboundDate: "2026-10-15", returnDate: "2026-10-22", price: 0 },
            { outboundDate: "2026-10-15", price: 500 }, // sin returnDate
            { outboundDate: "2026-10-16", returnDate: "2026-10-23", price: 480, currency: "USD" },
          ],
        },
      ],
    };
    const rows = mapLiteApiMatrixRows(raw, params);
    expect(rows).toEqual([
      { outboundDate: "2026-10-16", returnDate: "2026-10-23", price: 480, currency: "USD" },
    ]);
  });

  it("usa la moneda del request si la celda no la trae", () => {
    const raw = { data: [{ cells: [{ outboundDate: "2026-10-15", returnDate: "2026-10-22", price: 700 }] }] };
    expect(mapLiteApiMatrixRows(raw, params)[0].currency).toBe("USD");
  });

  it("devuelve [] ante formas vacías o inesperadas", () => {
    expect(mapLiteApiMatrixRows({}, params)).toEqual([]);
    expect(mapLiteApiMatrixRows({ data: [] }, params)).toEqual([]);
    expect(mapLiteApiMatrixRows(null, params)).toEqual([]);
  });
});
