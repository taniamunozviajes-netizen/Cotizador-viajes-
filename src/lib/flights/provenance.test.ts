import { describe, expect, it } from "vitest";
import { createProvenance } from "./provenance";

describe("createProvenance", () => {
  it("crea un objeto de procedencia completo para un resultado vendible", () => {
    const prov = createProvenance({
      provider: "ignav",
      market: "AR",
      currency: "USD",
      kind: "sellable",
      confidence: "confirmed",
      priceType: "search",
      usd: { amount: 1200, rate: 1, stale: false },
    });

    expect(prov.provider).toBe("ignav");
    expect(prov.market).toBe("AR");
    expect(prov.pos.country).toBe("AR");
    expect(prov.pos.granularity).toBe("country");
    expect(prov.kind).toBe("sellable");
    expect(prov.confidence).toBe("confirmed");
    expect(prov.priceType).toBe("search");
    expect(prov.usd.amount).toBe(1200);
    expect(prov.warnings).toEqual([]);
  });

  it("asigna valores por defecto coherentes para fuentes de referencia", () => {
    const prov = createProvenance({
      provider: "itamx",
      market: "US",
      pos: { salesCity: "NYC", granularity: "city" },
      currency: "USD",
    });

    expect(prov.provider).toBe("itamx");
    expect(prov.market).toBe("US");
    expect(prov.pos.salesCity).toBe("NYC");
    expect(prov.pos.granularity).toBe("city");
    expect(prov.kind).toBe("reference");
    expect(prov.confidence).toBe("estimated");
  });
});
