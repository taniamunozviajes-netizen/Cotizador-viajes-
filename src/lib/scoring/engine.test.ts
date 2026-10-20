import { describe, expect, it } from "vitest";
import { score, weightedOverall } from "./engine";
import { DEFAULT_WEIGHTS } from "./weights";
import type { PreferenceProfile, ScoreCandidate } from "./types";

/** A: barata pero mala (2 escalas, larga, autoconexión, nocturna). */
const A: ScoreCandidate = {
  id: "A", priceUsd: 500, durationMinutes: 1200, stops: 2, overnight: true, selfTransfer: true,
};
/** B: +80 pero directa, corta, buenos horarios. */
const B: ScoreCandidate = {
  id: "B", priceUsd: 580, durationMinutes: 700, stops: 0, overnight: false, selfTransfer: false,
};
/** C: cara (+80% sobre la más barata). */
const C: ScoreCandidate = {
  id: "C", priceUsd: 900, durationMinutes: 800, stops: 1, overnight: false, selfTransfer: false,
};

const def: PreferenceProfile = { weights: DEFAULT_WEIGHTS };

describe("score — rankings nombrados", () => {
  it("Cheapest es la de menor priceUsd", () => {
    expect(score([A, B, C], def).cheapest?.candidate.id).toBe("A");
  });

  it("Best Overall NO es la más barata cuando una un poco más cara es mucho mejor", () => {
    const r = score([A, B, C], def);
    expect(r.bestOverall?.candidate.id).toBe("B");
    expect(r.cheapest?.candidate.id).toBe("A");
  });

  it("Best Value y Best Schedule también eligen la buena (B) en este set", () => {
    const r = score([A, B, C], def);
    expect(r.bestValue?.candidate.id).toBe("B");
    expect(r.bestSchedule?.candidate.id).toBe("B");
  });

  it("con price=100% Best Overall colapsa a la más barata", () => {
    const r = score([A, B, C], {
      weights: { price: 100, duration: 0, stops: 0, schedule: 0, hotel: 0, risk: 0 },
    });
    expect(r.bestOverall?.candidate.id).toBe("A");
  });

  it("cheapestWithBaggage devuelve el más barato con hasCheckedBag: true aunque cheapest no tenga equipaje", () => {
    const sinEquipaje: ScoreCandidate = {
      id: "sin-equipaje",
      priceUsd: 400,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      hasCheckedBag: false,
    };
    const conEquipaje1: ScoreCandidate = {
      id: "con-equipaje-1",
      priceUsd: 480,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      hasCheckedBag: true,
    };
    const conEquipaje2: ScoreCandidate = {
      id: "con-equipaje-2",
      priceUsd: 550,
      durationMinutes: 650,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      hasCheckedBag: true,
    };

    const r = score([sinEquipaje, conEquipaje1, conEquipaje2], def);
    expect(r.cheapest?.candidate.id).toBe("sin-equipaje");
    expect(r.cheapestWithBaggage?.candidate.id).toBe("con-equipaje-1");
  });

  it("cheapestWithBaggage es null si ningún candidato tiene equipaje", () => {
    const r = score([A, B, C], def);
    expect(r.cheapestWithBaggage).toBeNull();
  });
});

describe("score — reproducibilidad", () => {
  it("mismos inputs → mismos overall (determinista)", () => {
    const r1 = score([A, B, C], def);
    const r2 = score([C, A, B], def); // orden de entrada distinto
    const byId = (r: typeof r1) =>
      Object.fromEntries(r.ranked.map((x) => [x.candidate.id, x.overall]));
    expect(byId(r1)).toEqual(byId(r2));
  });

  it("ranked viene ordenado por overall desc", () => {
    const r = score([A, B, C], def);
    const overalls = r.ranked.map((x) => x.overall);
    expect([...overalls].sort((a, b) => b - a)).toEqual(overalls);
  });
});

describe("score — delta y premium (cap +25%)", () => {
  it("delta vs la más barata y flag premium sobre el cap", () => {
    const r = score([A, B, C], def);
    const byId = Object.fromEntries(r.ranked.map((x) => [x.candidate.id, x]));
    expect(byId.A.deltaVsCheapestUsd).toBe(0);
    expect(byId.B.deltaVsCheapestUsd).toBe(80);
    expect(byId.B.premium).toBe(false); // +16% < 25%
    expect(byId.C.premium).toBe(true); // +80% > 25%
  });

  it("premiumUplift configurable", () => {
    const r = score([A, B, C], def, { premiumUplift: 0.1 });
    const b = r.ranked.find((x) => x.candidate.id === "B");
    expect(b?.premium).toBe(true); // +16% > 10%
  });
});

describe("score — restricciones duras (filtran, no ponderan)", () => {
  it("maxStops elimina candidatos", () => {
    const r = score([A, B, C], { weights: DEFAULT_WEIGHTS, constraints: { maxStops: 0 } });
    expect(r.consideredCount).toBe(1);
    expect(r.filteredOutCount).toBe(2);
    expect(r.cheapest?.candidate.id).toBe("B");
  });

  it("budgetUsdMax elimina las caras", () => {
    const r = score([A, B, C], { weights: DEFAULT_WEIGHTS, constraints: { budgetUsdMax: 600 } });
    expect(r.ranked.map((x) => x.candidate.id).sort()).toEqual(["A", "B"]);
  });

  it("noSelfTransfer / noOvernight filtran por señal", () => {
    const r = score([A, B, C], { weights: DEFAULT_WEIGHTS, constraints: { noSelfTransfer: true } });
    expect(r.ranked.some((x) => x.candidate.id === "A")).toBe(false);
  });

  it("todo filtrado → rankings null", () => {
    const r = score([A, B, C], { weights: DEFAULT_WEIGHTS, constraints: { budgetUsdMax: 100 } });
    expect(r.bestOverall).toBeNull();
    expect(r.cheapest).toBeNull();
    expect(r.consideredCount).toBe(0);
  });
});

describe("score — nivel paquete (hotel)", () => {
  it("con datos de hotel, el sub-score de hotel aplica y desempata", () => {
    // Dos paquetes con MISMO precio total y vuelo idéntico; difiere el hotel.
    const P1: ScoreCandidate = { id: "P1", priceUsd: 800, durationMinutes: 700, stops: 0, overnight: false, selfTransfer: false, hotelStars: 3, hotelPriceUsd: 300 };
    const P2: ScoreCandidate = { id: "P2", priceUsd: 800, durationMinutes: 700, stops: 0, overnight: false, selfTransfer: false, hotelStars: 5, hotelPriceUsd: 300 };
    const r = score([P1, P2], { weights: DEFAULT_WEIGHTS });
    expect(r.ranked[0].subScores.hotel).toBeDefined();
    expect(r.bestOverall?.candidate.id).toBe("P2"); // mejor hotel (5★) gana
  });

  it("sin datos de hotel, el criterio hotel no existe (vuelos solos)", () => {
    const r = score([A, B], { weights: DEFAULT_WEIGHTS });
    expect(r.ranked[0].subScores.hotel).toBeUndefined();
  });
});

describe("weightedOverall — re-normaliza sobre criterios presentes", () => {
  it("ignora 'hotel' cuando no está en los sub-scores (vuelo solo)", () => {
    const sub = { price: 1, duration: 0.5, stops: 0.5, schedule: 1 };
    // hotel:10 no debería restar: se renormaliza sobre price/duration/stops/schedule.
    const withHotelWeight = weightedOverall(sub, DEFAULT_WEIGHTS);
    const noHotelWeight = weightedOverall(sub, { ...DEFAULT_WEIGHTS, hotel: 0 });
    expect(withHotelWeight).toBeCloseTo(noHotelWeight, 10);
  });
});

describe("score — riesgo de estructura (risk)", () => {
  it("un candidato sin riskLevel NO tiene risk en sus subScores", () => {
    const r = score([A, B], def);
    expect(r.ranked[0].subScores.risk).toBeUndefined();
    expect(r.ranked[1].subScores.risk).toBeUndefined();
  });

  it("entre dos candidatos idénticos salvo el riesgo, gana el de menor riesgo", () => {
    const seguro: ScoreCandidate = {
      id: "seguro",
      priceUsd: 600,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      riskLevel: 0.1,
    };
    const riesgoso: ScoreCandidate = {
      id: "riesgoso",
      priceUsd: 600,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      riskLevel: 0.8,
    };
    const r = score([riesgoso, seguro], def);
    expect(r.bestOverall?.candidate.id).toBe("seguro");
    expect(r.ranked[0].candidate.id).toBe("seguro");
    expect(r.ranked[0].subScores.risk ?? 0).toBeGreaterThan(r.ranked[1].subScores.risk ?? 0);
  });

  it("un candidato barato pero muy riesgoso puede perder contra uno más caro y seguro", () => {
    // Barato pero riesgo máximo (ej. dos tickets separados sin protección)
    const baratoRiesgoso: ScoreCandidate = {
      id: "barato-riesgoso",
      priceUsd: 500,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      riskLevel: 1,
    };
    // Algo más caro (+40 USD) pero 100% seguro (round-trip verificado)
    const caroSeguro: ScoreCandidate = {
      id: "caro-seguro",
      priceUsd: 540,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      riskLevel: 0,
    };
    // Tercer candidato de referencia para abrir el rango de precios de la búsqueda
    const caroReferencia: ScoreCandidate = {
      id: "caro-ref",
      priceUsd: 900,
      durationMinutes: 800,
      stops: 1,
      overnight: false,
      selfTransfer: false,
      riskLevel: 0,
    };

    const r = score([baratoRiesgoso, caroSeguro, caroReferencia], def);
    expect(r.cheapest?.candidate.id).toBe("barato-riesgoso");
    expect(r.bestOverall?.candidate.id).toBe("caro-seguro");

    // subScores.risk explica por qué: caro-seguro tiene 1 y barato-riesgoso tiene 0
    const scCaro = r.ranked.find((x) => x.candidate.id === "caro-seguro");
    const scBarato = r.ranked.find((x) => x.candidate.id === "barato-riesgoso");
    expect(scCaro?.subScores.risk).toBe(1);
    expect(scBarato?.subScores.risk).toBe(0);
  });

  it("riesgo 0 da sub-score 1 y riesgo 1 da sub-score 0", () => {
    const c0: ScoreCandidate = {
      id: "c0",
      priceUsd: 500,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      riskLevel: 0,
    };
    const c1: ScoreCandidate = {
      id: "c1",
      priceUsd: 500,
      durationMinutes: 700,
      stops: 0,
      overnight: false,
      selfTransfer: false,
      riskLevel: 1,
    };
    const r = score([c0, c1], def);
    const byId = Object.fromEntries(r.ranked.map((x) => [x.candidate.id, x]));
    expect(byId.c0.subScores.risk).toBe(1);
    expect(byId.c1.subScores.risk).toBe(0);
  });
});

describe("score — escala más corta (shortestLayover)", () => {
  const L = (id: string, priceUsd: number, longestLayoverHours: number | null | undefined): ScoreCandidate => ({
    id, priceUsd, durationMinutes: 600, stops: 1, overnight: false, selfTransfer: false, longestLayoverHours,
  });

  it("la menor escala más larga gana, aunque sea más cara que la más barata", () => {
    const r = score([L("larga", 300, 7.5), L("corta", 420, 0.75), L("media", 350, 2)], def);
    expect(r.shortestLayover?.candidate.id).toBe("corta");
    expect(r.cheapest?.candidate.id).toBe("larga");
  });

  it("a igual espera desempata por precio", () => {
    const r = score([L("cara", 500, 1), L("barata", 400, 1)], def);
    expect(r.shortestLayover?.candidate.id).toBe("barata");
  });

  it("sin dato de escalas no participa; sin ninguno con dato → null", () => {
    expect(score([L("sin", 100, null), L("con", 900, 3)], def).shortestLayover?.candidate.id).toBe("con");
    expect(score([L("a", 100, null), L("b", 200, undefined)], def).shortestLayover).toBeNull();
  });

  it("un directo (0 h) es la escala más corta", () => {
    expect(score([L("dir", 800, 0), L("esc", 300, 1)], def).shortestLayover?.candidate.id).toBe("dir");
  });

  it("maxLayoverHours ahora filtra con la escala real del vuelo", () => {
    const r = score([L("larga", 300, 7.5), L("corta", 420, 0.75)], { ...def, constraints: { maxLayoverHours: 4 } });
    expect(r.ranked.map((x) => x.candidate.id)).toEqual(["corta"]);
  });
});
