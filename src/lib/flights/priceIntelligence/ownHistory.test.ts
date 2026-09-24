import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_LOOKBACK_DAYS,
  DEFAULT_MIN_POINTS,
  contextFromObservations,
  createOwnHistoryPort,
  trendOf,
  usableObservations,
} from "./ownHistory";
import {
  allowedContextNumbers,
  emptyContext,
  withinLookback,
  type PriceContextQuery,
} from "../priceIntelligence";
import type { PriceObservation } from "../priceHistory";

const BASE_NOW_ISO = "2026-09-20T12:00:00.000Z";
const BASE_NOW_MS = Date.parse(BASE_NOW_ISO);

function daysAgo(days: number, fromMs = BASE_NOW_MS): string {
  return new Date(fromMs - days * 86_400_000).toISOString();
}

/** Helper para construir observaciones con defaults sanos y vendibles. */
function makeObs(overrides: Partial<PriceObservation> = {}): PriceObservation {
  return {
    itineraryKey: "EZE-MIA-2026-10-01-AA",
    origin: "EZE",
    destination: "MIA",
    departureDate: "2026-10-01",
    priceUsd: 500,
    currency: "USD",
    rawPrice: 500,
    provider: "test-provider",
    market: "AR",
    observedAt: daysAgo(5),
    kind: "sellable",
    confidence: "confirmed",
    ...overrides,
  };
}

describe("ownHistory - regla central: muestra insuficiente NO estima", () => {
  it("con menos observaciones que minPoints devuelve source none, sin percentil y reason sample-too-small", () => {
    // 3 observaciones con minPoints default de 8: no alcanza para estadística seria
    const obs = [
      makeObs({ priceUsd: 400 }),
      makeObs({ priceUsd: 500 }),
      makeObs({ priceUsd: 600 }),
    ];
    const q: PriceContextQuery = {
      origin: "EZE",
      destination: "MIA",
      priceUsd: 500,
    };

    const ctx = contextFromObservations(obs, q, BASE_NOW_MS);

    expect(ctx.source).toBe("none");
    expect(ctx.kind).toBe("dato");
    expect(ctx.percentile).toBeNull();
    expect(ctx.medianUsd).toBeNull();
    expect(ctx.minUsd).toBeNull();
    expect(ctx.maxUsd).toBeNull();
    expect(ctx.trend).toBe("unknown");
    expect(ctx.reason).toBe("sample-too-small");
    // Muestra exactamente cuántas hay para saber cuánto falta para el piso
    expect(ctx.sampleSize).toBe(3);
  });

  it("con cero observaciones útiles devuelve reason no-data y sampleSize 0", () => {
    const q: PriceContextQuery = {
      origin: "EZE",
      destination: "MIA",
      priceUsd: 500,
    };

    const ctx = contextFromObservations([], q, BASE_NOW_MS);

    expect(ctx.source).toBe("none");
    expect(ctx.percentile).toBeNull();
    expect(ctx.medianUsd).toBeNull();
    expect(ctx.reason).toBe("no-data");
    expect(ctx.sampleSize).toBe(0);
  });

  it("respeta minPoints personalizado si la query lo pide", () => {
    // 4 observaciones alcanzan si el llamador baja minPoints a 4
    const obs = [
      makeObs({ priceUsd: 400 }),
      makeObs({ priceUsd: 450 }),
      makeObs({ priceUsd: 500 }),
      makeObs({ priceUsd: 550 }),
    ];
    const q: PriceContextQuery = {
      origin: "EZE",
      destination: "MIA",
      priceUsd: 450,
      minPoints: 4,
    };

    const ctx = contextFromObservations(obs, q, BASE_NOW_MS);

    expect(ctx.source).toBe("own-history");
    expect(ctx.sampleSize).toBe(4);
    expect(ctx.percentile).not.toBeNull();
  });
});

describe("usableObservations - solo cuenta lo confirmado y vendible", () => {
  it("descarta precios de referencia, estimados o menores o iguales a cero", () => {
    const mixed: PriceObservation[] = [
      makeObs({ priceUsd: 500, kind: "sellable", confidence: "confirmed" }),
      makeObs({ priceUsd: 400, kind: "reference", confidence: "confirmed" }),
      makeObs({ priceUsd: 300, kind: "sellable", confidence: "estimated" }),
      makeObs({ priceUsd: 0, kind: "sellable", confidence: "confirmed" }),
      makeObs({ priceUsd: -50, kind: "sellable", confidence: "confirmed" }),
    ];

    const clean = usableObservations(mixed);

    expect(clean).toHaveLength(1);
    expect(clean[0].priceUsd).toBe(500);
  });

  it("10 observaciones donde 6 son referencia o estimadas caen bajo el umbral con sampleSize 4", () => {
    // 4 vendibles confirmadas + 3 referencias + 3 estimadas = 10 totales, 4 útiles
    const obs: PriceObservation[] = [
      makeObs({ priceUsd: 500 }),
      makeObs({ priceUsd: 520 }),
      makeObs({ priceUsd: 540 }),
      makeObs({ priceUsd: 560 }),
      makeObs({ priceUsd: 400, kind: "reference" }),
      makeObs({ priceUsd: 410, kind: "reference" }),
      makeObs({ priceUsd: 420, kind: "reference" }),
      makeObs({ priceUsd: 450, confidence: "estimated" }),
      makeObs({ priceUsd: 460, confidence: "estimated" }),
      makeObs({ priceUsd: 470, confidence: "estimated" }),
    ];
    const q: PriceContextQuery = {
      origin: "EZE",
      destination: "MIA",
      priceUsd: 520,
    };

    const ctx = contextFromObservations(obs, q, BASE_NOW_MS);

    expect(ctx.source).toBe("none");
    expect(ctx.reason).toBe("sample-too-small");
    expect(ctx.sampleSize).toBe(4);
    expect(ctx.percentile).toBeNull();
  });
});

describe("withinLookback y ventana temporal", () => {
  it("descarta observaciones que exceden lookbackDays relativo a nowMs", () => {
    const obs = [
      makeObs({ observedAt: daysAgo(10) }),
      makeObs({ observedAt: daysAgo(89) }),
      makeObs({ observedAt: daysAgo(95) }),
      makeObs({ observedAt: daysAgo(200) }),
    ];

    const res = withinLookback(obs, 90, BASE_NOW_MS);

    expect(res).toHaveLength(2);
  });

  it("observaciones de 200 días quedan fuera con default 90 y entran con lookbackDays 365", () => {
    // 7 observaciones recientes + 1 vieja de 200 días
    const recent = Array.from({ length: 7 }, (_, i) =>
      makeObs({ priceUsd: 500 + i * 10, observedAt: daysAgo(10 + i) }),
    );
    const old = makeObs({ priceUsd: 450, observedAt: daysAgo(200) });
    const all = [...recent, old];

    // Con default 90 días: la vieja queda afuera, 7 < 8 -> sample-too-small
    const qDefault: PriceContextQuery = {
      origin: "EZE",
      destination: "MIA",
      priceUsd: 500,
    };
    const ctxDefault = contextFromObservations(all, qDefault, BASE_NOW_MS);
    expect(ctxDefault.sampleSize).toBe(7);
    expect(ctxDefault.reason).toBe("sample-too-small");
    expect(ctxDefault.lookbackDays).toBe(DEFAULT_LOOKBACK_DAYS);

    // Con ventana ampliada a 365 días: entra la 8va observación y hay muestra suficiente
    const q365: PriceContextQuery = {
      origin: "EZE",
      destination: "MIA",
      priceUsd: 500,
      lookbackDays: 365,
    };
    const ctx365 = contextFromObservations(all, q365, BASE_NOW_MS);
    expect(ctx365.sampleSize).toBe(8);
    expect(ctx365.source).toBe("own-history");
    expect(ctx365.lookbackDays).toBe(365);
  });
});

describe("percentil de precio", () => {
  // Muestra conocida de 10 puntos: 100, 200, 300, ..., 1000
  const sample10 = Array.from({ length: 10 }, (_, i) =>
    makeObs({ priceUsd: (i + 1) * 100, observedAt: daysAgo(i + 1) }),
  );

  it("calcula la fracción de la muestra menor o igual al precio consultado", () => {
    // Mínimo de la muestra (100): 1 de 10 -> 0.1
    const ctxMin = contextFromObservations(
      sample10,
      { origin: "EZE", destination: "MIA", priceUsd: 100 },
      BASE_NOW_MS,
    );
    expect(ctxMin.percentile).toBe(0.1);

    // Máximo de la muestra (1000): 10 de 10 -> 1.0
    const ctxMax = contextFromObservations(
      sample10,
      { origin: "EZE", destination: "MIA", priceUsd: 1000 },
      BASE_NOW_MS,
    );
    expect(ctxMax.percentile).toBe(1);

    // Precio del medio (500): 5 de 10 -> 0.5
    const ctxMid = contextFromObservations(
      sample10,
      { origin: "EZE", destination: "MIA", priceUsd: 500 },
      BASE_NOW_MS,
    );
    expect(ctxMid.percentile).toBe(0.5);

    // Precio por debajo de toda la muestra: 0 de 10 -> 0
    const ctxBelow = contextFromObservations(
      sample10,
      { origin: "EZE", destination: "MIA", priceUsd: 50 },
      BASE_NOW_MS,
    );
    expect(ctxBelow.percentile).toBe(0);

    // Precio por encima de toda la muestra: 10 de 10 -> 1.0
    const ctxAbove = contextFromObservations(
      sample10,
      { origin: "EZE", destination: "MIA", priceUsd: 1500 },
      BASE_NOW_MS,
    );
    expect(ctxAbove.percentile).toBe(1);
  });
});

describe("medianUsd, minUsd, maxUsd", () => {
  it("se calculan exclusivamente a partir de la muestra filtrada", () => {
    // 10 puntos válidos entre 100 y 1000
    const valids = Array.from({ length: 10 }, (_, i) =>
      makeObs({ priceUsd: (i + 1) * 100, observedAt: daysAgo(5) }),
    );
    // Ruido que no debe entrar en el cálculo
    const noise = [
      makeObs({ priceUsd: 10, kind: "reference" }),
      makeObs({ priceUsd: 9999, confidence: "estimated" }),
      makeObs({ priceUsd: 5, observedAt: daysAgo(300) }),
    ];

    const ctx = contextFromObservations(
      [...valids, ...noise],
      { origin: "EZE", destination: "MIA", priceUsd: 500 },
      BASE_NOW_MS,
    );

    expect(ctx.minUsd).toBe(100);
    expect(ctx.maxUsd).toBe(1000);
    // Mediana de [100..1000] paso 100: (500 + 600) / 2 = 550
    expect(ctx.medianUsd).toBe(550);
  });
});

describe("trendOf", () => {
  it("devuelve unknown con menos de 4 puntos", () => {
    const obs3 = [
      makeObs({ priceUsd: 500, observedAt: daysAgo(3) }),
      makeObs({ priceUsd: 600, observedAt: daysAgo(2) }),
      makeObs({ priceUsd: 700, observedAt: daysAgo(1) }),
    ];
    expect(trendOf(obs3)).toBe("unknown");
    expect(trendOf([])).toBe("unknown");
  });

  it("devuelve up cuando los precios suben claramente mas del 5%", () => {
    // Mitad vieja: 500, 500 (promedio 500). Mitad nueva: 900, 900 (promedio 900).
    const obs = [
      makeObs({ priceUsd: 500, observedAt: daysAgo(4) }),
      makeObs({ priceUsd: 500, observedAt: daysAgo(3) }),
      makeObs({ priceUsd: 900, observedAt: daysAgo(2) }),
      makeObs({ priceUsd: 900, observedAt: daysAgo(1) }),
    ];
    expect(trendOf(obs)).toBe("up");
  });

  it("devuelve down cuando los precios bajan claramente mas del 5%", () => {
    // Mitad vieja: 900, 900. Mitad nueva: 500, 500.
    const obs = [
      makeObs({ priceUsd: 900, observedAt: daysAgo(4) }),
      makeObs({ priceUsd: 900, observedAt: daysAgo(3) }),
      makeObs({ priceUsd: 500, observedAt: daysAgo(2) }),
      makeObs({ priceUsd: 500, observedAt: daysAgo(1) }),
    ];
    expect(trendOf(obs)).toBe("down");
  });

  it("devuelve flat cuando la variacion es menor al 5%", () => {
    // Mitad vieja: 500. Mitad nueva: 510. Cambio: +2% (ruido, no tendencia)
    const obs = [
      makeObs({ priceUsd: 500, observedAt: daysAgo(4) }),
      makeObs({ priceUsd: 500, observedAt: daysAgo(3) }),
      makeObs({ priceUsd: 510, observedAt: daysAgo(2) }),
      makeObs({ priceUsd: 510, observedAt: daysAgo(1) }),
    ];
    expect(trendOf(obs)).toBe("flat");
  });

  it("ordena por observedAt sin importar el orden del array de entrada", () => {
    // Pasadas desordenadas en el array: debe ordenar por fecha y detectar suba
    const desordenadas = [
      makeObs({ priceUsd: 900, observedAt: daysAgo(1) }),
      makeObs({ priceUsd: 500, observedAt: daysAgo(4) }),
      makeObs({ priceUsd: 900, observedAt: daysAgo(2) }),
      makeObs({ priceUsd: 500, observedAt: daysAgo(3) }),
    ];
    expect(trendOf(desordenadas)).toBe("up");
  });
});

describe("createOwnHistoryPort", () => {
  it("crea un puerto con id own-history, kind dato y delega en el lector con origen y destino", () => {
    const mockObs = Array.from({ length: 8 }, (_, i) =>
      makeObs({ priceUsd: 500 + i * 20, observedAt: daysAgo(2) }),
    );
    const mockReader = vi.fn().mockReturnValue(mockObs);

    const port = createOwnHistoryPort(mockReader);

    expect(port.id).toBe("own-history");
    expect(port.kind).toBe("dato");

    const res = port.context({
      origin: "COR",
      destination: "MIA",
      priceUsd: 540,
      now: () => BASE_NOW_MS,
    });

    expect(mockReader).toHaveBeenCalledTimes(1);
    expect(mockReader).toHaveBeenCalledWith({ origin: "COR", destination: "MIA" });
    expect(res.source).toBe("own-history");
    expect(res.sampleSize).toBe(8);
  });
});

describe("allowedContextNumbers", () => {
  it("incluye metricas redondeadas del contexto y no numeros inventados", () => {
    const ctx = {
      source: "own-history",
      kind: "dato" as const,
      sampleSize: 14,
      percentile: 0.254, // percentil 25
      medianUsd: 550.4,
      minUsd: 120.1,
      maxUsd: 980.9,
      trend: "up" as const,
      lookbackDays: 90,
    };

    const allowed = allowedContextNumbers(ctx);

    expect(allowed.has(14)).toBe(true); // sampleSize
    expect(allowed.has(90)).toBe(true); // lookbackDays
    expect(allowed.has(25)).toBe(true); // percentil redondeado a entero
    expect(allowed.has(550)).toBe(true); // mediana redondeada
    expect(allowed.has(120)).toBe(true); // min redondeado
    expect(allowed.has(981)).toBe(true); // max redondeado
    expect(allowed.has(3)).toBe(true); // ordinal chico (0..10)

    // Un numero que no figura en el contexto ni en 0..10 no debe estar
    expect(allowed.has(7777)).toBe(false);
  });

  it("soporta contexto vacio sin tirar error y sin percentil ni medianas", () => {
    const empty = emptyContext("no-data", 0, 90);
    const allowed = allowedContextNumbers(empty);

    expect(allowed.has(0)).toBe(true);
    expect(allowed.has(90)).toBe(true);
    expect(allowed.has(7777)).toBe(false);
  });
});
