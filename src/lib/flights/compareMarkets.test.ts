import { describe, expect, it } from "vitest";
import {
  compareMarkets,
  DEFAULT_MARKET_PRIORITY,
  marketsToTry,
  MAX_MARKETS,
} from "./compareMarkets";
import { productKey } from "./identity";
import type { FlightResult, FlightSearchParams } from "./types";
import type { Pax } from "@/lib/quote/v2/types";

const dummyPax: Pax = { adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 };

const dummyOffer: FlightResult = {
  id: "f-base-1",
  provider: "ignav",
  bookable: true,
  ignavId: "ig-base-1",
  price: 1000,
  priceUsd: 1000,
  currency: "USD",
  cabinClass: "economy",
  outbound: {
    carrier: "AA",
    durationMinutes: 540,
    stops: 0,
    segments: [
      {
        from: "EZE",
        to: "MIA",
        carrier: "AA",
        flightNumber: "900",
        departsAt: "2026-11-10T10:00:00Z",
        arrivesAt: "2026-11-10T19:00:00Z",
        durationMinutes: 540,
      },
    ],
  },
  inbound: null,
  bookingUrl: "",
  provenance: {
    provider: "ignav",
    market: "AR",
    pos: {
      granularity: "country",
      country: "AR",
      derived: false,
      requestedMarket: "AR",
    },
    currency: "USD",
    fetchedAt: "2026-09-22T00:00:00Z",
    kind: "sellable",
    priceType: "search",
    confidence: "confirmed",
    usd: {
      amount: 1000,
      rate: 1,
      asOf: "2026-09-22T00:00:00Z",
      stale: false,
    },
    warnings: [],
  },
};

function cloneWithPrice(base: FlightResult, priceUsd: number, market = "US"): FlightResult {
  return {
    ...base,
    id: `f-${market}-${priceUsd}`,
    price: priceUsd,
    priceUsd,
    provenance: base.provenance
      ? {
          ...base.provenance,
          market,
          usd: {
            ...base.provenance.usd,
            amount: priceUsd,
          },
        }
      : undefined,
  };
}

describe("compareMarkets — 1. Invariante de seguridad", () => {
  it("un precio no verificado nunca es sellable: sale como reference, con priceUsd null y warning", async () => {
    // Simulamos un mercado donde no hay inventario ('gone') y otro donde la red/proveedor falla ('unverifiable')
    const searcher = async (params: FlightSearchParams) => {
      if (params.market === "US") {
        return []; // Inventario vacío -> status 'gone'
      }
      throw new Error("Falla de conexión con proveedor en ES"); // Provoca 'unverifiable'
    };

    const res = await compareMarkets(
      { offer: dummyOffer, pax: dummyPax, markets: ["US", "ES"] },
      searcher,
    );

    const quoteUs = res.quotes.find((q) => q.market === "US")!;
    expect(quoteUs).toBeDefined();
    expect(quoteUs.kind).toBe("reference");
    expect(quoteUs.priceUsd).toBeNull();
    expect(quoteUs.deltaUsd).toBeNull();
    expect(quoteUs.status).toBe("gone");
    expect(quoteUs.warnings.length).toBeGreaterThanOrEqual(1);

    const quoteEs = res.quotes.find((q) => q.market === "ES")!;
    expect(quoteEs).toBeDefined();
    expect(quoteEs.kind).toBe("reference");
    expect(quoteEs.priceUsd).toBeNull();
    expect(quoteEs.deltaUsd).toBeNull();
    expect(quoteEs.status).toBe("unverifiable");
    expect(quoteEs.warnings.length).toBeGreaterThanOrEqual(1);

    // bestSellable NUNCA puede ser reference
    expect(res.bestSellable).toBeNull();
  });

  it("bestSellable nunca elige una quote de kind 'reference' aunque hubiera parecido más barata", async () => {
    // Si la búsqueda devuelve vacío, no hay precio verificado y no debe seleccionarse como vendible
    const searcher = async () => [];
    const res = await compareMarkets(
      { offer: dummyOffer, pax: dummyPax, markets: ["US"] },
      searcher,
    );

    expect(res.quotes[0].kind).toBe("reference");
    expect(res.bestSellable).toBeNull();
  });
});

describe("compareMarkets — 2. marketsToTry", () => {
  it("excluye el mercado base de los candidatos", () => {
    // Si el base es US, no debe incluirse US entre los targets
    const targetsUs = marketsToTry("US");
    expect(targetsUs).not.toContain("US");
    expect(targetsUs).toEqual(["ES", "BR", "CL"]);

    // Si el base es AR, no lo incluye y toma la prioridad por defecto
    const targetsAr = marketsToTry("AR");
    expect(targetsAr).not.toContain("AR");
    expect(targetsAr).toEqual(["US", "ES", "BR"]);
  });

  it("deduplica y es case-insensitive", () => {
    const targets = marketsToTry("ar", ["us", "US", "es", "ES", "cl"]);
    expect(targets).toEqual(["US", "ES", "CL"]);

    const targetsExcludeCase = marketsToTry("us", ["US", "es", "br"]);
    expect(targetsExcludeCase).toEqual(["ES", "BR"]);
  });

  it("respeta el tope duro MAX_MARKETS", () => {
    const targets = marketsToTry("AR", ["US", "ES", "BR", "CL", "MX"]);
    expect(targets).toHaveLength(MAX_MARKETS);
    expect(targets).toEqual(["US", "ES", "BR"]);

    // Aunque se intente forzar un maxMarkets mayor, no supera MAX_MARKETS
    const targetsCapped = marketsToTry("AR", ["US", "ES", "BR", "CL", "MX"], 10);
    expect(targetsCapped).toHaveLength(MAX_MARKETS);
  });

  it("usa DEFAULT_MARKET_PRIORITY cuando no se le pasan mercados o la lista está vacía", () => {
    expect(marketsToTry("AR")).toEqual([...DEFAULT_MARKET_PRIORITY.slice(0, MAX_MARKETS)]);
    expect(marketsToTry("AR", [])).toEqual([...DEFAULT_MARKET_PRIORITY.slice(0, MAX_MARKETS)]);
  });

  it("respeta maxMarkets si es menor al tope", () => {
    expect(marketsToTry("AR", ["US", "ES", "BR"], 2)).toEqual(["US", "ES"]);
    expect(marketsToTry("AR", undefined, 1)).toEqual(["US"]);
  });
});

describe("compareMarkets — 3. Tope de llamadas (red de seguridad)", () => {
  it("nunca supera MAX_MARKETS llamadas al searcher ante listas largas", async () => {
    let searchCalls = 0;
    // Hacemos que cada mercado mejore para que no corte por falta de mejora
    const searcher = async (params: FlightSearchParams) => {
      searchCalls++;
      return [cloneWithPrice(dummyOffer, 800, params.market)];
    };

    const requestedMarkets = ["US", "ES", "BR", "CL", "MX", "UY", "CO", "PE"];
    const res = await compareMarkets(
      {
        offer: dummyOffer,
        pax: dummyPax,
        markets: requestedMarkets,
        maxMarkets: 10,
      },
      searcher,
    );

    expect(searchCalls).toBeLessThanOrEqual(MAX_MARKETS);
    expect(searchCalls).toBe(MAX_MARKETS);
    expect(res.marketsTried).toBe(MAX_MARKETS);
    expect(res.quotes).toHaveLength(MAX_MARKETS);
    expect(res.stoppedBy).toBe("cap");
  });
});

describe("compareMarkets — 4. Parada temprana", () => {
  it("con dos mercados seguidos sin mejora, corta con 'no-improvement' y no prueba el resto", async () => {
    let searchCalls = 0;
    const searcher = async (params: FlightSearchParams) => {
      searchCalls++;
      if (params.market === "US") {
        return [cloneWithPrice(dummyOffer, 1100, "US")]; // Más caro (+100) -> no mejora (1)
      }
      if (params.market === "ES") {
        return [cloneWithPrice(dummyOffer, 1000, "ES")]; // Mismo precio (delta 0) -> no mejora (2)
      }
      if (params.market === "BR") {
        return [cloneWithPrice(dummyOffer, 500, "BR")]; // Mucho más barato, pero no debería llegar
      }
      return [];
    };

    const res = await compareMarkets(
      { offer: dummyOffer, pax: dummyPax, markets: ["US", "ES", "BR"] },
      searcher,
    );

    expect(searchCalls).toBe(2);
    expect(res.stoppedBy).toBe("no-improvement");
    expect(res.quotes).toHaveLength(2);
    expect(res.quotes.map((q) => q.market)).toEqual(["US", "ES"]);
    expect(res.bestSellable).toBeNull();
  });
});

describe("compareMarkets — 5. bestSellable", () => {
  it("elige el verificado más barato entre los que mejoraron", async () => {
    const searcher = async (params: FlightSearchParams) => {
      const prices: Record<string, number> = {
        US: 900, // -100
        ES: 800, // -200 (campeón)
        BR: 850, // -150
      };
      const price = prices[params.market] ?? 1000;
      return [cloneWithPrice(dummyOffer, price, params.market)];
    };

    const res = await compareMarkets(
      { offer: dummyOffer, pax: dummyPax, markets: ["US", "ES", "BR"] },
      searcher,
    );

    expect(res.bestSellable).not.toBeNull();
    expect(res.bestSellable?.market).toBe("ES");
    expect(res.bestSellable?.priceUsd).toBe(800);
    expect(res.bestSellable?.deltaUsd).toBe(-200);
    expect(res.bestSellable?.kind).toBe("sellable");
  });

  it("retorna null si ningún mercado mejoró (caso normal)", async () => {
    const searcher = async (params: FlightSearchParams) => {
      const prices: Record<string, number> = {
        US: 1050, // +50
        ES: 1000, // 0
      };
      const price = prices[params.market] ?? 1000;
      return [cloneWithPrice(dummyOffer, price, params.market)];
    };

    const res = await compareMarkets(
      { offer: dummyOffer, pax: dummyPax, markets: ["US", "ES"] },
      searcher,
    );

    expect(res.bestSellable).toBeNull();
    expect(res.stoppedBy).toBe("no-improvement");
  });
});

describe("compareMarkets — 6. deltaUsd y productKey", () => {
  it("calcula deltaUsd negativo cuando otro mercado es más barato y conserva productKey del campeón", async () => {
    const searcher = async (params: FlightSearchParams) => {
      return [cloneWithPrice(dummyOffer, 850, params.market)];
    };

    const res = await compareMarkets(
      { offer: dummyOffer, pax: dummyPax, markets: ["US"] },
      searcher,
    );

    const quoteUs = res.quotes[0];
    expect(quoteUs.deltaUsd).toBe(-150);
    expect(res.basePriceUsd).toBe(1000);
    expect(res.baseMarket).toBe("AR");
    expect(res.productKey).toBe(productKey(dummyOffer));
  });
});
