import { describe, expect, it } from "vitest";
import { areComparable, priceStateFromQuoteStatus, priceStateOf, verifiedAtOf } from "./priceState";

const base = { fetchedAt: "2026-10-04T12:00:00.000Z" };

describe("priceStateOf", () => {
  it("una fuente de referencia siempre es 'reference'", () => {
    expect(priceStateOf({ ...base, kind: "reference", confidence: "estimated" })).toBe("reference");
    expect(priceStateOf({ ...base, kind: "reference", confidence: "confirmed" })).toBe("reference");
  });

  it("fuente vendible sin confirmar = 'candidate'; confirmada = 'sellable'", () => {
    expect(priceStateOf({ ...base, kind: "sellable", confidence: "estimated" })).toBe("candidate");
    expect(priceStateOf({ ...base, kind: "sellable", confidence: "confirmed" })).toBe("sellable");
  });

  it("la verificación manda: confirmada o con cambio = 'sellable'; desaparecida = 'stale'", () => {
    const v = (status: "confirmed" | "changed" | "gone" | "unverifiable") => ({
      ...base,
      kind: "sellable" as const,
      confidence: "estimated" as const,
      verification: {
        status,
        at: "2026-10-04T13:00:00.000Z",
        against: { provider: "ignav", market: "US", pos: { granularity: "country" as const, derived: true, requestedMarket: "US" } },
        previousUsd: 900,
        deltaUsd: 0,
      },
    });
    expect(priceStateOf(v("confirmed"))).toBe("sellable");
    expect(priceStateOf(v("changed"))).toBe("sellable");
    expect(priceStateOf(v("gone"))).toBe("stale");
    expect(priceStateOf(v("unverifiable"))).toBe("candidate");
  });

  it("sin procedencia no se afirma nada: 'candidate'", () => {
    expect(priceStateOf(undefined)).toBe("candidate");
  });
});

describe("verifiedAtOf", () => {
  it("solo un precio vendible tiene fecha de verificación", () => {
    expect(verifiedAtOf({ ...base, kind: "reference", confidence: "estimated" })).toBeNull();
    expect(verifiedAtOf({ ...base, kind: "sellable", confidence: "estimated" })).toBeNull();
    expect(verifiedAtOf({ ...base, kind: "sellable", confidence: "confirmed" })).toBe(base.fetchedAt);
  });
});

describe("priceStateFromQuoteStatus", () => {
  it("mapea los cuatro estados de un ítem de cotización", () => {
    expect(priceStateFromQuoteStatus("confirmed")).toBe("sellable");
    expect(priceStateFromQuoteStatus("estimated")).toBe("candidate");
    expect(priceStateFromQuoteStatus("reference")).toBe("reference");
    expect(priceStateFromQuoteStatus("stale")).toBe("stale");
  });
});

describe("areComparable", () => {
  it("solo se comparan precios en el mismo estado", () => {
    expect(areComparable(["reference", "reference"])).toBe(true);
    expect(areComparable(["sellable", "sellable"])).toBe(true);
    expect(areComparable(["reference", "sellable"])).toBe(false);
    expect(areComparable(["sellable", "stale"])).toBe(false);
    expect(areComparable([])).toBe(true);
  });
});
