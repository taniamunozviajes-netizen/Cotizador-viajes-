import { describe, expect, it } from "vitest";
import { assembleMatrix, buildDateWindow, type MatrixPriceRow } from "./matrix";

describe("buildDateWindow", () => {
  it("genera [base-flex .. base+flex] en orden", () => {
    expect(buildDateWindow("2026-09-10", 2)).toEqual([
      "2026-09-08",
      "2026-09-09",
      "2026-09-10",
      "2026-09-11",
      "2026-09-12",
    ]);
  });

  it("descarta fechas anteriores a notBefore", () => {
    expect(buildDateWindow("2026-09-10", 2, "2026-09-10")).toEqual([
      "2026-09-10",
      "2026-09-11",
      "2026-09-12",
    ]);
  });

  it("flex 0 devuelve solo la base", () => {
    expect(buildDateWindow("2026-09-10", 0)).toEqual(["2026-09-10"]);
  });
});

describe("assembleMatrix", () => {
  const outbound = ["2026-09-10", "2026-09-11"];
  const ret = ["2026-09-14", "2026-09-15"];
  const rows: MatrixPriceRow[] = [
    { outboundDate: "2026-09-10", returnDate: "2026-09-14", price: 500, currency: "USD" },
    { outboundDate: "2026-09-10", returnDate: "2026-09-15", price: 460, currency: "USD" },
    { outboundDate: "2026-09-11", returnDate: "2026-09-14", price: 520, currency: "USD" },
    { outboundDate: "2026-09-11", returnDate: "2026-09-15", price: 480, currency: "USD" },
  ];

  it("crea una celda por par válido y marca el más barato", () => {
    const m = assembleMatrix("2026-09-10", "2026-09-14", outbound, ret, rows);
    expect(m.cells).toHaveLength(4);
    expect(m.cheapest).toEqual({ outboundDate: "2026-09-10", returnDate: "2026-09-15", price: 460 });
    expect(m.currency).toBe("USD");
  });

  it("omite pares inválidos (vuelta no posterior a ida)", () => {
    // vuelta el mismo día o antes que la ida no debe generar celda
    const m = assembleMatrix(
      "2026-09-10",
      "2026-09-10",
      ["2026-09-10", "2026-09-11"],
      ["2026-09-10", "2026-09-11"],
      [{ outboundDate: "2026-09-10", returnDate: "2026-09-11", price: 300 }],
    );
    // pares válidos: (10→11). (10→10),(11→10),(11→11) inválidos.
    expect(m.cells).toHaveLength(1);
    expect(m.cells[0]).toMatchObject({ outboundDate: "2026-09-10", returnDate: "2026-09-11", price: 300 });
  });

  it("deja price=null cuando no hay dato para el par", () => {
    const m = assembleMatrix("2026-09-10", "2026-09-14", outbound, ret, [
      { outboundDate: "2026-09-10", returnDate: "2026-09-14", price: 500, currency: "USD" },
    ]);
    const missing = m.cells.find((c) => c.outboundDate === "2026-09-11" && c.returnDate === "2026-09-15");
    expect(missing?.price).toBeNull();
  });
});
