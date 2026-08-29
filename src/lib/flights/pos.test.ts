import { describe, expect, it } from "vitest";
import { marketToSalesCity, resolveSalesCity } from "./pos";

describe("marketToSalesCity", () => {
  it("mapea países conocidos a su ciudad de venta", () => {
    expect(marketToSalesCity("US")).toBe("NYC");
    expect(marketToSalesCity("AR")).toBe("BUE");
    expect(marketToSalesCity("es")).toBe("MAD"); // case-insensitive
  });

  it("devuelve undefined para país desconocido o vacío", () => {
    expect(marketToSalesCity("ZZ")).toBeUndefined();
    expect(marketToSalesCity("")).toBeUndefined();
    expect(marketToSalesCity(null)).toBeUndefined();
    expect(marketToSalesCity(undefined)).toBeUndefined();
  });
});

describe("resolveSalesCity", () => {
  it("prioriza el override manual (env/panel) sobre el market", () => {
    expect(resolveSalesCity("LAX", "AR")).toBe("LAX");
    expect(resolveSalesCity("  NYC  ", "AR")).toBe("NYC");
  });

  it("deriva del market cuando no hay override", () => {
    expect(resolveSalesCity("", "US")).toBe("NYC");
    expect(resolveSalesCity(undefined, "GB")).toBe("LON");
    expect(resolveSalesCity(null, "US")).toBe("NYC");
  });

  it("devuelve undefined si no hay override ni mapeo del market", () => {
    expect(resolveSalesCity("", "ZZ")).toBeUndefined();
    expect(resolveSalesCity(undefined, undefined)).toBeUndefined();
  });
});
