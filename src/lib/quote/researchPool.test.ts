import { describe, expect, it } from "vitest";
import { buildResearchPool, canonicalDestination, type PooledItinerary } from "./researchPool";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { PreferenceProfile, ScoreCandidate } from "@/lib/scoring/types";

const profile: PreferenceProfile = { weights: DEFAULT_WEIGHTS };

/** Helper para armar un itinerario del pool con defaults razonables. */
function it_(
  id: string,
  destination: string,
  priceUsd: number,
  extra: Partial<ScoreCandidate> = {},
  over: Partial<PooledItinerary> = {},
): PooledItinerary {
  const candidate: ScoreCandidate = {
    id,
    priceUsd,
    durationMinutes: extra.durationMinutes ?? 700,
    stops: extra.stops ?? 0,
    overnight: extra.overnight ?? false,
    selfTransfer: extra.selfTransfer ?? false,
    confidence: extra.confidence ?? "confirmed",
  };
  return {
    destination,
    candidate,
    signature: over.signature ?? `${destination}|${id}`,
    productKey: over.productKey,
    display: over.display ?? { stops: candidate.stops, durationMinutes: candidate.durationMinutes },
  };
}

describe("canonicalDestination — metros multi-aeropuerto", () => {
  it("colapsa EZE/AEP a BUE y FCO/CIA a ROM", () => {
    expect(canonicalDestination("EZE")).toBe("BUE");
    expect(canonicalDestination("aep")).toBe("BUE");
    expect(canonicalDestination("FCO")).toBe("ROM");
  });
  it("un IATA desconocido queda como su propio código", () => {
    expect(canonicalDestination("MAD")).toBe("MAD");
    expect(canonicalDestination(" bcn ")).toBe("BCN");
  });
});

describe("buildResearchPool — SOLO confirmados", () => {
  it("descarta los estimados: nunca se rankean como vendibles", () => {
    const inputs = [
      it_("a", "MAD", 500, { confidence: "confirmed" }),
      it_("b", "MAD", 400, { confidence: "estimated" }), // más barato pero estimado → fuera
    ];
    const r = buildResearchPool(inputs, profile);
    expect(r.droppedNotConfirmed).toBe(1);
    expect(r.pool.map((p) => p.candidate.id)).toEqual(["a"]);
    expect(r.byDestination[0].ranking.cheapest?.candidate.id).toBe("a");
  });

  it("descarta ofertas de mercado alternativo no verificadas (regla F2)", () => {
    const unverifiedAltMarket = {
      ...it_("alt-1", "MAD", 350, { confidence: "confirmed" }),
      provenance: {
        provider: "ignav",
        market: "ES",
        pos: { granularity: "country" as const, country: "ES", derived: false, requestedMarket: "ES" },
        currency: "EUR",
        fetchedAt: "2026-09-22T00:00:00Z",
        kind: "sellable" as const,
        priceType: "search" as const,
        confidence: "confirmed" as const,
        usd: { amount: 350, rate: 1, asOf: null, stale: false },
        warnings: [{ code: "alt-market-unverified" as const, market: "ES" }],
      },
    };
    const r = buildResearchPool([unverifiedAltMarket], profile);
    expect(r.droppedNotConfirmed).toBe(1);
    expect(r.pool).toHaveLength(0);
  });
});

describe("buildResearchPool — dedupe por firma", () => {
  it("misma firma conserva el más barato", () => {
    const inputs = [
      it_("x1", "MAD", 600, {}, { signature: "sig-dup" }),
      it_("x2", "MAD", 550, {}, { signature: "sig-dup" }),
    ];
    const r = buildResearchPool(inputs, profile);
    expect(r.droppedDuplicate).toBe(1);
    expect(r.pool).toHaveLength(1);
    expect(r.pool[0].candidate.id).toBe("x2");
  });

  // F5: el mismo vuelo cotizado en dos mercados es UNA opción, no dos.
  it("mismo productKey en mercados distintos colapsa en el más barato", () => {
    const inputs = [
      it_("ar", "MAD", 900, {}, { signature: "sig-ar", productKey: "prod-1" }),
      it_("us", "MAD", 820, {}, { signature: "sig-us", productKey: "prod-1" }),
    ];
    const r = buildResearchPool(inputs, profile);
    expect(r.droppedDuplicate).toBe(1);
    expect(r.pool).toHaveLength(1);
    expect(r.pool[0].candidate.id).toBe("us");
  });

  it("sin productKey sigue deduplicando por firma (productos distintos no se mezclan)", () => {
    const inputs = [
      it_("a", "MAD", 900, {}, { signature: "sig-a" }),
      it_("b", "MAD", 820, {}, { signature: "sig-b" }),
    ];
    const r = buildResearchPool(inputs, profile);
    expect(r.droppedDuplicate).toBe(0);
    expect(r.pool).toHaveLength(2);
  });
});

describe("buildResearchPool — por destino y campeones", () => {
  const inputs = [
    // Madrid: barato
    it_("mad-cheap", "MAD", 700, { stops: 1, durationMinutes: 900 }),
    it_("mad-good", "MAD", 760, { stops: 0, durationMinutes: 700 }),
    // Barcelona: más caro
    it_("bcn-1", "BCN", 850, { stops: 0, durationMinutes: 720 }),
    it_("bcn-2", "BCN", 990, { stops: 1, durationMinutes: 1000 }),
    // Roma (FCO se canonicaliza a ROM)
    it_("rom-1", "FCO", 820, { stops: 0, durationMinutes: 740 }),
  ];

  it("agrupa por destino canónico (FCO → ROM)", () => {
    const r = buildResearchPool(inputs, profile);
    const dests = r.byDestination.map((d) => d.destination).sort();
    expect(dests).toEqual(["BCN", "MAD", "ROM"]);
    expect(r.destinationsConsidered).toBe(3);
  });

  it("cada destino se scorea por separado (normalización propia)", () => {
    const r = buildResearchPool(inputs, profile);
    const mad = r.byDestination.find((d) => d.destination === "MAD")!;
    // Dentro de Madrid, la buena (directa/corta, +60) puede ganar al más barato.
    expect(mad.ranking.cheapest?.candidate.id).toBe("mad-cheap");
    expect(mad.ranking.consideredCount).toBe(2);
  });

  it("champions = mejor de cada destino, ordenados por precio USD asc", () => {
    const r = buildResearchPool(inputs, profile);
    expect(r.champions).toHaveLength(3);
    const prices = r.champions.map((c) => c.scored.candidate.priceUsd);
    expect([...prices].sort((a, b) => a - b)).toEqual(prices); // ya ordenado asc
    // El campeón más barato es de Madrid.
    expect(r.champions[0].destination).toBe("MAD");
  });

  it("byDestination ordenado por precio del mejor general (asc)", () => {
    const r = buildResearchPool(inputs, profile);
    const usd = r.byDestination.map((d) => d.bestOverallUsd ?? Infinity);
    expect([...usd].sort((a, b) => a - b)).toEqual(usd);
  });
});

describe("buildResearchPool — restricciones y vacío", () => {
  it("aplica restricciones del perfil (budget) por destino", () => {
    const inputs = [it_("a", "MAD", 700), it_("b", "MAD", 1200)];
    const r = buildResearchPool(inputs, { weights: DEFAULT_WEIGHTS, constraints: { budgetUsdMax: 800 } });
    const mad = r.byDestination.find((d) => d.destination === "MAD")!;
    expect(mad.ranking.ranked.map((x) => x.candidate.id)).toEqual(["a"]);
  });

  it("pool vacío → sin destinos ni campeones", () => {
    const r = buildResearchPool([], profile);
    expect(r.byDestination).toHaveLength(0);
    expect(r.champions).toHaveLength(0);
    expect(r.destinationsConsidered).toBe(0);
  });
});
