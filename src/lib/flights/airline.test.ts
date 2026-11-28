import { describe, expect, it } from "vitest";
import { airlineIata, airlineLogoUrl, airlineName } from "./airline";

describe("airline helpers", () => {
  it("resuelve códigos IATA directos", () => {
    expect(airlineIata("AR")).toBe("AR");
    expect(airlineIata("AA")).toBe("AA");
    expect(airlineIata("IB")).toBe("IB");
    expect(airlineIata("LA")).toBe("LA");
    expect(airlineIata("FO")).toBe("FO");
  });

  it("resuelve nombres textuales al código IATA correcto", () => {
    expect(airlineIata("Aerolineas Argentinas")).toBe("AR");
    expect(airlineIata("Aerolíneas Argentinas")).toBe("AR");
    expect(airlineIata("American Airlines")).toBe("AA");
    expect(airlineIata("LATAM Airlines")).toBe("LA");
    expect(airlineIata("Air Europa")).toBe("UX");
    expect(airlineIata("Copa Airlines")).toBe("CM");
  });

  it("devuelve el nombre legible completo", () => {
    expect(airlineName("AR")).toBe("Aerolíneas Argentinas");
    expect(airlineName("IB")).toBe("Iberia");
    expect(airlineName("UX")).toBe("Air Europa");
    expect(airlineName("LA")).toBe("LATAM Airlines");
    expect(airlineName("Desconocida")).toBe("Desconocida");
  });

  it("genera la URL del logo en base al IATA", () => {
    expect(airlineLogoUrl("Aerolineas Argentinas")).toBe("https://images.kiwi.com/airlines/64/AR.png");
    expect(airlineLogoUrl("IB")).toBe("https://images.kiwi.com/airlines/64/IB.png");
  });
});
