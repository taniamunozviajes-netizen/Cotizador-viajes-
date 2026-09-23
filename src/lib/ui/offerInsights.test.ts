import { describe, expect, it } from "vitest";
import {
  bagsLabel,
  marketRows,
  marketsSummary,
  needsRiskAck,
  riskTone,
  structuresSummary,
  toneClass,
  verifyLabel,
} from "./offerInsights";
import type { CompareMarketsResult, MarketQuote } from "@/lib/flights/compareMarkets";
import type { TripStructure } from "@/lib/flights/tripStructure";
import type { VerifyOutcome } from "@/lib/flights/verify";

const dummyQuote = (over: Partial<MarketQuote> = {}): MarketQuote => ({
  market: "US",
  kind: "reference",
  priceUsd: null,
  deltaUsd: null,
  status: "unverifiable",
  offer: null,
  warnings: [],
  ...over,
});

const dummyCompareResult = (over: Partial<CompareMarketsResult> = {}): CompareMarketsResult => ({
  productKey: "pk-test",
  baseMarket: "AR",
  basePriceUsd: 1000,
  quotes: [],
  bestSellable: null,
  marketsTried: 0,
  stoppedBy: "exhausted",
  ...over,
});

const dummyStructure = (over: Partial<TripStructure> = {}): TripStructure => ({
  id: "ts-test",
  kind: "round-trip",
  legs: [],
  totalUsd: 1000,
  conditions: {
    bags: { carryOn: 1, checked: 1 },
    selfTransfer: false,
    tickets: 1,
    carriers: ["IB"],
  },
  risks: [],
  sellable: true,
  savingUsd: null,
  ...over,
});

describe("marketRows", () => {
  it("un precio de referencia nunca muestra número aunque traiga priceUsd o null", () => {
    // Si no está verificado no se cotiza: raya y sin delta
    const res = dummyCompareResult({
      quotes: [
        dummyQuote({ market: "US", kind: "reference", priceUsd: null, deltaUsd: null }),
        // Caso defensivo: aunque venga un número en priceUsd, al ser reference NO se muestra
        dummyQuote({ market: "BR", kind: "reference", priceUsd: 850, deltaUsd: -150 }),
        // Vendible sí muestra el precio formateado y el delta
        dummyQuote({ market: "ES", kind: "sellable", priceUsd: 900, deltaUsd: -100 }),
      ],
    });

    const rows = marketRows(res);

    expect(rows[0]).toMatchObject({
      market: "US",
      priceText: "—",
      deltaText: "",
      sellable: false,
    });

    expect(rows[1]).toMatchObject({
      market: "BR",
      priceText: "—",
      deltaText: "",
      sellable: false,
    });

    expect(rows[2]).toMatchObject({
      market: "ES",
      priceText: "US$ 900",
      deltaText: "−US$ 100",
      sellable: true,
    });
  });

  it("best marca solo al mejor vendible", () => {
    const esQuote = dummyQuote({ market: "ES", kind: "sellable", priceUsd: 800, deltaUsd: -200 });
    const res = dummyCompareResult({
      quotes: [
        dummyQuote({ market: "US", kind: "sellable", priceUsd: 950, deltaUsd: -50 }),
        esQuote,
        dummyQuote({ market: "BR", kind: "reference", priceUsd: null, deltaUsd: null }),
      ],
      bestSellable: esQuote,
    });

    const rows = marketRows(res);

    expect(rows.find((r) => r.market === "ES")?.best).toBe(true);
    expect(rows.find((r) => r.market === "US")?.best).toBe(false);
    expect(rows.find((r) => r.market === "BR")?.best).toBe(false);
  });

  it("si bestSellable es null, ninguna fila tiene best en true", () => {
    const res = dummyCompareResult({
      quotes: [
        dummyQuote({ market: "US", kind: "reference", priceUsd: null }),
        dummyQuote({ market: "ES", kind: "reference", priceUsd: null }),
      ],
      bestSellable: null,
    });

    const rows = marketRows(res);
    expect(rows.every((r) => !r.best)).toBe(true);
  });

  it("propaga la primera advertencia si existe o null", () => {
    const res = dummyCompareResult({
      quotes: [
        dummyQuote({ market: "ES", warnings: ["Requiere tarjeta emitida en destino", "Otra"] }),
        dummyQuote({ market: "US", warnings: [] }),
      ],
    });

    const rows = marketRows(res);
    expect(rows[0].warning).toBe("Requiere tarjeta emitida en destino");
    expect(rows[1].warning).toBeNull();
  });
});

describe("needsRiskAck", () => {
  it("devuelve true si la estructura tiene algún riesgo con severidad high", () => {
    const s = dummyStructure({
      sellable: true,
      risks: [
        { code: "separate-tickets", message: "Dos tickets separados", severity: "high" },
        { code: "mixed-carriers", message: "Distintas aerolíneas", severity: "info" },
      ],
    });
    expect(needsRiskAck(s)).toBe(true);
  });

  it("devuelve true si sellable es false, incluso sin riesgos high", () => {
    const sSinRiesgos = dummyStructure({
      sellable: false,
      risks: [],
    });
    expect(needsRiskAck(sSinRiesgos)).toBe(true);

    const sConWarn = dummyStructure({
      sellable: false,
      risks: [{ code: "unverified-leg", message: "Tramo sin verificar", severity: "warn" }],
    });
    expect(needsRiskAck(sConWarn)).toBe(true);
  });

  it("devuelve false si es vendible y solo tiene riesgos warn o info", () => {
    const s = dummyStructure({
      sellable: true,
      risks: [
        { code: "baggage-recheck", message: "Despachar de nuevo", severity: "warn" },
        { code: "mixed-carriers", message: "Combinación de carriers", severity: "info" },
      ],
    });
    expect(needsRiskAck(s)).toBe(false);

    const sLimpia = dummyStructure({ sellable: true, risks: [] });
    expect(needsRiskAck(sLimpia)).toBe(false);
  });

  it("devuelve false para estructura undefined", () => {
    expect(needsRiskAck(undefined)).toBe(false);
  });
});

describe("verifyLabel", () => {
  it("confirmed da tono ok y texto sin cambios", () => {
    const outcome: VerifyOutcome = {
      status: "confirmed",
      offer: null,
      previousUsd: 1000,
      currentUsd: 1000,
      deltaUsd: 0,
      verifiedAt: "2026-09-23T00:00:00Z",
      against: null,
    };
    expect(verifyLabel(outcome)).toEqual({
      text: "Sigue vendible · sin cambios",
      tone: "ok",
    });
  });

  it("changed con delta positivo dice Subió, incluye ambos precios y delta", () => {
    const outcome: VerifyOutcome = {
      status: "changed",
      offer: null,
      previousUsd: 1000,
      currentUsd: 1150,
      deltaUsd: 150,
      verifiedAt: "2026-09-23T00:00:00Z",
      against: null,
    };
    const res = verifyLabel(outcome);
    expect(res.tone).toBe("warn");
    expect(res.text).toContain("Subió");
    expect(res.text).toContain("US$ 1.000");
    expect(res.text).toContain("US$ 1.150");
    expect(res.text).toContain("+US$ 150");
    expect(res.text).toBe("Subió: US$ 1.000 → US$ 1.150 (+US$ 150)");
  });

  it("changed con delta negativo dice Bajó, incluye ambos precios y delta", () => {
    const outcome: VerifyOutcome = {
      status: "changed",
      offer: null,
      previousUsd: 1000,
      currentUsd: 850,
      deltaUsd: -150,
      verifiedAt: "2026-09-23T00:00:00Z",
      against: null,
    };
    const res = verifyLabel(outcome);
    expect(res.tone).toBe("warn");
    expect(res.text).toContain("Bajó");
    expect(res.text).toContain("US$ 1.000");
    expect(res.text).toContain("US$ 850");
    expect(res.text).toContain("−US$ 150");
    expect(res.text).toBe("Bajó: US$ 1.000 → US$ 850 (−US$ 150)");
  });

  it("gone da tono high y texto avisando que no está disponible", () => {
    const outcome: VerifyOutcome = {
      status: "gone",
      offer: null,
      previousUsd: 1000,
      currentUsd: null,
      deltaUsd: null,
      verifiedAt: "2026-09-23T00:00:00Z",
      against: null,
    };
    expect(verifyLabel(outcome)).toEqual({
      text: "Ya no está disponible al precio buscado.",
      tone: "high",
    });
  });

  it("unverifiable da tono warn y aclara precio de referencia", () => {
    const outcome: VerifyOutcome = {
      status: "unverifiable",
      offer: null,
      previousUsd: 1000,
      currentUsd: null,
      deltaUsd: null,
      verifiedAt: "2026-09-23T00:00:00Z",
      against: null,
    };
    expect(verifyLabel(outcome)).toEqual({
      text: "No se pudo verificar con este proveedor: el precio es de referencia.",
      tone: "warn",
    });
  });
});

describe("marketsSummary", () => {
  it("con bestSellable menciona el mercado y el ahorro verificado", () => {
    const res = dummyCompareResult({
      bestSellable: dummyQuote({ market: "ES", deltaUsd: -120 }),
    });
    expect(marketsSummary(res)).toBe("ES sale US$ 120 menos, verificado.");
  });

  it("sin bestSellable dice que ninguno mejora (caso normal, no error)", () => {
    const res = dummyCompareResult({
      quotes: [dummyQuote({ market: "US" }), dummyQuote({ market: "BR" })],
      bestSellable: null,
    });
    expect(marketsSummary(res)).toBe("Ningún otro mercado mejora este precio.");
  });

  it("con quotes vacío dice que no se probó ninguno", () => {
    const res = dummyCompareResult({
      quotes: [],
      bestSellable: null,
    });
    expect(marketsSummary(res)).toBe("No se probó ningún otro mercado.");
  });
});

describe("structuresSummary", () => {
  it("sin combinación dice que no conviene por separado", () => {
    expect(structuresSummary([])).toBe(
      "No conviene comprarlo por separado: el ida y vuelta está mejor."
    );

    const soloRt = dummyStructure({ kind: "round-trip" });
    expect(structuresSummary([soloRt])).toBe(
      "No conviene comprarlo por separado: el ida y vuelta está mejor."
    );
  });

  it("con combinación vendible menciona ahorro y cantidad de tickets", () => {
    const combo = dummyStructure({
      kind: "one-way-combo",
      sellable: true,
      savingUsd: -75,
      conditions: {
        bags: { carryOn: 1, checked: 1 },
        selfTransfer: false,
        tickets: 2,
        carriers: ["IB", "UX"],
      },
    });
    expect(structuresSummary([combo])).toBe("Por separado ahorra US$ 75, pero son 2 tickets.");
  });

  it("con combinación no vendible aclara tramo sin verificar y que no es vendible", () => {
    const combo = dummyStructure({
      kind: "one-way-combo",
      sellable: false,
      savingUsd: -120,
      conditions: {
        bags: { carryOn: 1, checked: 1 },
        selfTransfer: false,
        tickets: 2,
        carriers: ["IB", "UX"],
      },
    });
    expect(structuresSummary([combo])).toBe(
      "Por separado ahorraría US$ 120, pero hay un tramo sin verificar: no es vendible."
    );
  });
});

describe("toneClass y riskTone", () => {
  it("toneClass mapea tonos a clases CSS del workspace", () => {
    expect(toneClass("high")).toBe("qb-alert");
    expect(toneClass("warn")).toBe("tb-callout is-warn");
    expect(toneClass("info")).toBe("ws-info");
    expect(toneClass("ok")).toBe("ws-info");
  });

  it("riskTone mapea las tres severidades de StructureRisk a NoteTone", () => {
    expect(riskTone("high")).toBe("high");
    expect(riskTone("warn")).toBe("warn");
    expect(riskTone("info")).toBe("info");
  });
});

describe("bagsLabel", () => {
  it("con carry-on y 1 despachada", () => {
    const s = dummyStructure({
      conditions: {
        bags: { carryOn: 1, checked: 1 },
        selfTransfer: false,
        tickets: 1,
        carriers: [],
      },
    });
    expect(bagsLabel(s)).toBe("carry-on · 1 despachada");
  });

  it("sin carry-on y 1 despachada", () => {
    const s = dummyStructure({
      conditions: {
        bags: { carryOn: 0, checked: 1 },
        selfTransfer: false,
        tickets: 1,
        carriers: [],
      },
    });
    expect(bagsLabel(s)).toBe("sin carry-on · 1 despachada");
  });

  it("con 2 despachadas usa el plural despachadas", () => {
    const s = dummyStructure({
      conditions: {
        bags: { carryOn: 1, checked: 2 },
        selfTransfer: false,
        tickets: 1,
        carriers: [],
      },
    });
    expect(bagsLabel(s)).toBe("carry-on · 2 despachadas");
  });

  it("sin nada despachado", () => {
    const sConCarry = dummyStructure({
      conditions: {
        bags: { carryOn: 1, checked: 0 },
        selfTransfer: false,
        tickets: 1,
        carriers: [],
      },
    });
    expect(bagsLabel(sConCarry)).toBe("carry-on · sin valija despachada");

    const sSinCarry = dummyStructure({
      conditions: {
        bags: { carryOn: 0, checked: 0 },
        selfTransfer: false,
        tickets: 1,
        carriers: [],
      },
    });
    expect(bagsLabel(sSinCarry)).toBe("sin carry-on · sin valija despachada");
  });
});
