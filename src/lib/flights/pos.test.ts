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
  it("prioriza el market explícito del request sobre el override (A/B sin falso negativo)", () => {
    // Con override configurado como "LAX", pedidos con market "AR" y "US" dan sus POS respectivos
    expect(resolveSalesCity("LAX", "AR")).toBe("BUE");
    expect(resolveSalesCity("LAX", "US")).toBe("NYC");
  });

  it("aplica el override configurado cuando no hay market o el país no está mapeado", () => {
    expect(resolveSalesCity("LAX", undefined)).toBe("LAX");
    expect(resolveSalesCity("  NYC  ", "")).toBe("NYC");
    expect(resolveSalesCity("LAX", "ZZ")).toBe("LAX");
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
