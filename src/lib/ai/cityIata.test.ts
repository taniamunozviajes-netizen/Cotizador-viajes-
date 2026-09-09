import { describe, it, expect } from "vitest";
import { cityToIata, extractRouteFromCities, normalizeCity } from "./cityIata";

describe("cityToIata", () => {
  it("mapea nombres comunes con y sin acentos", () => {
    expect(cityToIata("Madrid")).toBe("MAD");
    expect(cityToIata("Córdoba")).toBe("COR");
    expect(cityToIata("ROMA")).toBe("FCO");
    expect(cityToIata("Nueva York")).toBe("JFK");
  });
  it("devuelve null para desconocidos", () => {
    expect(cityToIata("Narnia")).toBeNull();
  });
});

describe("normalizeCity", () => {
  it("saca acentos y colapsa espacios", () => {
    expect(normalizeCity("  Córdoba  ")).toBe("cordoba");
    expect(normalizeCity("São Paulo")).toBe("sao paulo");
  });
});

describe("extractRouteFromCities", () => {
  it("detecta origen y destino en 'A a B'", () => {
    expect(extractRouteFromCities("Córdoba a Madrid")).toEqual({
      origins: ["COR"],
      destinations: ["MAD"],
    });
  });
  it("sin separador, todo son destinos", () => {
    const r = extractRouteFromCities("quiero conocer Madrid, Barcelona y Roma");
    expect(r.origins).toEqual([]);
    expect(r.destinations).toEqual(["MAD", "BCN", "FCO"]);
  });
  it("no confunde subcadenas (rio dentro de prioridad)", () => {
    const r = extractRouteFromCities("con prioridad al precio");
    expect(r.destinations).not.toContain("GIG");
  });
  it("vacío si no reconoce ciudades", () => {
    expect(extractRouteFromCities("un viaje barato")).toEqual({ origins: [], destinations: [] });
  });
});
