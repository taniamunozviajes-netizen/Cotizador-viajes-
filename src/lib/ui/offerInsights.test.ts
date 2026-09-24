import { describe, expect, it } from "vitest";
import {
  bagsLabel,
  marketRows,
  marketsSummary,
  medianLabel,
  needsRiskAck,
  priceContextLabel,
  rangeLabel,
  riskTone,
  sourceLabel,
  structuresSummary,
  toneClass,
  trendLabel,
  verifyLabel,
} from "./offerInsights";
import type { CompareMarketsResult, MarketQuote } from "@/lib/flights/compareMarkets";
import type { PriceContext } from "@/lib/flights/priceIntelligence";
import type { TripStructure } from "@/lib/flights/tripStructure";
import type { VerifyOutcome } from "@/lib/flights/verify";
import { usd } from "./money";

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

const dummyPriceContext = (over: Partial<PriceContext> = {}): PriceContext => ({
  source: "own-history",
  kind: "dato",
  sampleSize: 42,
  percentile: 0.5,
  medianUsd: 1000,
  minUsd: 800,
  maxUsd: 1300,
  trend: "flat",
  lookbackDays: 90,
  ...over,
});

describe("contexto histórico de precio", () => {
  it("el percentil nunca va solo: incluye siempre sampleSize además del percentil", () => {
    // Percentil 20 sobre 9 vs sobre 900 se leen igual si no se aclara la muestra
    const ctx = dummyPriceContext({ percentile: 0.2, sampleSize: 42 });
    const res = priceContextLabel(ctx);

    expect(res.text).toContain("20");
    expect(res.text).toContain("42");
    expect(res.text).toContain("percentil 20 sobre 42 observaciones");
  });

  it("muestra insuficiente dice cuántas hay y el mínimo sin estimar", () => {
    const ctx = dummyPriceContext({
      source: "none",
      percentile: null,
      sampleSize: 5,
      reason: "sample-too-small",
    });

    const resDefecto = priceContextLabel(ctx);
    expect(resDefecto.tone).toBe("info");
    expect(resDefecto.text).toContain("5");
    expect(resDefecto.text).toContain("8");
    expect(resDefecto.text).toBe(
      "Todavía no hay historia suficiente de esta ruta: 5 de 8 observaciones."
    );

    // Con minPoints explícito refleja el nuevo mínimo
    const resMin12 = priceContextLabel(ctx, 12);
    expect(resMin12.text).toContain("12");
    expect(resMin12.text).toBe(
      "Todavía no hay historia suficiente de esta ruta: 5 de 12 observaciones."
    );
  });

  it("sin datos del todo usa texto propio sin inventar números ni percentiles, con tono info", () => {
    const ctx = dummyPriceContext({
      source: "none",
      percentile: null,
      sampleSize: 0,
      reason: "no-data",
    });
    const res = priceContextLabel(ctx);

    expect(res.tone).toBe("info");
    expect(res.text).toBe("Sin historia previa de esta ruta todavía.");
    expect(res.text.toLowerCase()).not.toContain("percentil");
    expect(res.text).not.toContain("observaciones");
    expect(res.text).not.toContain("0");

    // Distinto al texto de muestra insuficiente
    const ctxChica = dummyPriceContext({
      source: "none",
      percentile: null,
      sampleSize: 3,
      reason: "sample-too-small",
    });
    expect(res.text).not.toBe(priceContextLabel(ctxChica).text);
  });

  it("tonos según conveniencia para el cliente respetan bordes exactos", () => {
    // <= 25 es ok (barato), >= 75 es warn (caro), intermedio es info
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.25 })).tone).toBe("ok");
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.26 })).tone).toBe("info");
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.74 })).tone).toBe("info");
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.75 })).tone).toBe("warn");
  });

  it("describe la posición del precio como barato, caro o en la mitad", () => {
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.25 })).text).toContain("barato");
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.75 })).text).toContain("caro");
    expect(priceContextLabel(dummyPriceContext({ percentile: 0.5 })).text).toContain("en la mitad");
  });

  it("medianLabel formatea con usd() o devuelve guion largo si es null", () => {
    expect(medianLabel(dummyPriceContext({ medianUsd: 1250 }))).toBe("US$ 1.250");
    expect(medianLabel(dummyPriceContext({ medianUsd: 1250 }))).toBe(usd(1250));

    // Guion largo em-dash, no un cero ni string vacío
    const sinMediana = medianLabel(dummyPriceContext({ medianUsd: null }));
    expect(sinMediana).toBe("—");
    expect(sinMediana).not.toBe("US$ 0");
    expect(sinMediana).not.toBe("0");
    expect(sinMediana).not.toBe("");
  });

  it("rangeLabel muestra min y max con guion o string vacío si falta alguno", () => {
    const completo = dummyPriceContext({ minUsd: 800, maxUsd: 1200 });
    expect(rangeLabel(completo)).toBe(`${usd(800)} – ${usd(1200)}`);
    expect(rangeLabel(completo)).toBe("US$ 800 – US$ 1.200");

    expect(rangeLabel(dummyPriceContext({ minUsd: null, maxUsd: 1200 }))).toBe("");
    expect(rangeLabel(dummyPriceContext({ minUsd: 800, maxUsd: null }))).toBe("");
    expect(rangeLabel(dummyPriceContext({ minUsd: null, maxUsd: null }))).toBe("");
  });

  it("trendLabel cubre los cuatro casos y unknown devuelve string vacío", () => {
    expect(trendLabel(dummyPriceContext({ trend: "up" }))).toBe("La ruta viene subiendo");
    expect(trendLabel(dummyPriceContext({ trend: "down" }))).toBe("La ruta viene bajando");
    expect(trendLabel(dummyPriceContext({ trend: "flat" }))).toBe("La ruta viene estable");
    expect(trendLabel(dummyPriceContext({ trend: "unknown" }))).toBe("");
  });

  it("sourceLabel distingue medido de inferencia de tercero y vacío sin fuente", () => {
    // Medición propia
    expect(sourceLabel(dummyPriceContext({ source: "own-history", kind: "dato" }))).toBe("medido");

    // Inferencia de un tercero
    const inferencia = sourceLabel(dummyPriceContext({ source: "airhint", kind: "inferencia" }));
    expect(inferencia).toBe("estimado por un tercero");
    expect(inferencia).toContain("tercero");

    // Sin fuente devuelve vacío
    expect(sourceLabel(dummyPriceContext({ source: "none" }))).toBe("");
  });
});
