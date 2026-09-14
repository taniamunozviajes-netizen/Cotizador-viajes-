import { describe, expect, it } from "vitest";
import { flight, hotel, NOW, PAX2, SEARCH } from "./fixtures";
import { itemFromFlight, itemFromHotel } from "./items";
import { clientDocument } from "./document";
import { initialQuoteSessionV2, quoteReducerV2 } from "./reducer";
import type { QuoteSessionV2 } from "./types";

const F = itemFromFlight(flight(), { pax: PAX2, optionMarkup: 25, now: NOW });
const H = itemFromHotel(hotel(), { search: SEARCH, optionMarkup: 25, now: NOW });

function session(): QuoteSessionV2 {
  let s = initialQuoteSessionV2(25);
  s = { ...s, pax: PAX2, clientName: "Pérez", intent: { route: { origins: ["EZE"], destinations: ["GIG"] } } };
  s = quoteReducerV2(s, { type: "ADD_ITEM", item: F });
  s = quoteReducerV2(s, { type: "ADD_ITEM", item: H });
  s = quoteReducerV2(s, { type: "SET_ROUNDING", rounding: 10 });
  s = quoteReducerV2(s, { type: "ADD_OPTION" });
  s = quoteReducerV2(s, { type: "SET_OPTION_TEXT", includes: "- Vuelos\n- Hotel con desayuno\n", excludes: "Propinas" });
  return s;
}

describe("clientDocument", () => {
  it("una sección por opción con total redondeado y por persona", () => {
    const d = clientDocument(session());
    expect(d.title).toBe("Propuesta de viaje · GIG");
    expect(d.clientName).toBe("Pérez");
    expect(d.paxLabel).toBe("2 adultos");
    expect(d.dates).toBe("20 sep al 27 sep");
    expect(d.options.map((o) => o.label)).toEqual(["A", "B"]);
    expect(d.options[0].totalUsd).toBe(2210);
    expect(d.options[0].perPaxUsd).toBe(1105);
  });

  it("incluye cargado a mano, o derivado de los ítems si está vacío", () => {
    const d = clientDocument(session());
    expect(d.options[1].includes).toEqual(["Vuelos", "Hotel con desayuno"]);
    expect(d.options[1].excludes).toEqual(["Propinas"]);
    expect(d.options[0].includes[0]).toMatch(/^Vuelo: EZE → GIG/);
  });

  it("no filtra datos del vendedor (neto, margen, proveedor)", () => {
    const json = JSON.stringify(clientDocument(session()));
    expect(json).not.toMatch(/net|markup|margin|ignav|liteapi|source/i);
    expect(json).not.toContain("992");
  });

  it("omite opciones vacías", () => {
    const s = quoteReducerV2(initialQuoteSessionV2(), { type: "ADD_OPTION" });
    expect(clientDocument(s).options).toEqual([]);
  });
});
