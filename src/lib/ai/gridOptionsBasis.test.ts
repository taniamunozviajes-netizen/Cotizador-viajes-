import { describe, expect, it } from "vitest";
import { applyVerification, assembleDiscoveryGrid, type DiscoveryPriceRow } from "@/lib/flights/discovery";
import { topGridOptions } from "./gridOptions";

describe("topGridOptions — la IA recibe un solo tipo de precio", () => {
  const deps = ["2030-03-10", "2030-03-11"];
  const ref = (d: string, price: number): DiscoveryPriceRow => ({
    departureDate: d, nights: 7, price, currency: "USD", priceUsd: price, confidence: "estimated",
  });

  it("una celda verificada va con su precio de referencia y NO se anuncia como confirmada", () => {
    const grid = applyVerification(assembleDiscoveryGrid(deps[0], 7, deps, [7], [ref(deps[0], 1000), ref(deps[1], 1100)]), [
      { departureDate: deps[0], nights: 7, priceSellable: 1150, priceUsdSellable: 1150, currency: "USD", source: "ignav" },
    ]);
    const [first, second] = topGridOptions(grid);
    expect(first).toMatchObject({ departureDate: deps[0], priceUsd: 1000, confidence: "estimated" });
    expect(second).toMatchObject({ departureDate: deps[1], priceUsd: 1100, confidence: "estimated" });
  });

  it("en una grilla armada con fuente vendible, los precios sí son confirmados", () => {
    const row = (d: string, price: number): DiscoveryPriceRow => ({
      departureDate: d, nights: 7, price, currency: "USD", priceUsd: price, confidence: "confirmed",
    });
    const grid = assembleDiscoveryGrid(deps[0], 7, deps, [7], [row(deps[0], 1300), row(deps[1], 1250)]);
    expect(topGridOptions(grid).map((o) => o.confidence)).toEqual(["confirmed", "confirmed"]);
  });
});
