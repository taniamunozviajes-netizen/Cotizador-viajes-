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
  it("en una búsqueda normal MANDA el punto de venta del panel (antes no tenía efecto)", () => {
    // market = el de la agencia → gana lo configurado.
    expect(resolveSalesCity("BUE", "US", "US")).toBe("BUE");
    expect(resolveSalesCity("  LAX  ", "US", "US")).toBe("LAX");
    // sin market en el pedido, también.
    expect(resolveSalesCity("LAX", undefined, "US")).toBe("LAX");
  });

  it("sin punto de venta configurado, se deriva del market", () => {
    expect(resolveSalesCity("", "US", "US")).toBe("NYC");
    expect(resolveSalesCity(undefined, "GB", "GB")).toBe("LON");
    expect(resolveSalesCity(null, "US")).toBe("NYC");
  });

  it("en una comparación de mercados gana el market pedido (A/B con dos POS distintos)", () => {
    // La agencia opera en US con el panel en LAX; se compara contra AR y ES.
    expect(resolveSalesCity("LAX", "AR", "US")).toBe("BUE");
    expect(resolveSalesCity("LAX", "ES", "US")).toBe("MAD");
    // el mercado propio sigue usando el panel
    expect(resolveSalesCity("LAX", "US", "US")).toBe("LAX");
  });

  it("mercado alternativo sin mapeo: cae al configurado", () => {
    expect(resolveSalesCity("LAX", "ZZ", "US")).toBe("LAX");
  });

  it("devuelve undefined si no hay configurado ni mapeo del market", () => {
    expect(resolveSalesCity("", "ZZ", "US")).toBeUndefined();
    expect(resolveSalesCity(undefined, undefined)).toBeUndefined();
  });
});
