import { describe, expect, it } from "vitest";
import { offerQuestions, offerTag, parseAutonomy, policyFor } from "./autonomy";
import type { FlightResult } from "@/lib/flights/types";

function flight(over: Partial<FlightResult> = {}): FlightResult {
  const leg = {
    carrier: "AR",
    durationMinutes: 1040,
    stops: 1,
    segments: [
      { from: "COR", to: "AEP", departsAt: "2026-11-03T07:50", arrivesAt: "2026-11-03T09:10", carrier: "AR", flightNumber: "1551" },
      { from: "EZE", to: "MAD", departsAt: "2026-11-03T13:15", arrivesAt: "2026-11-04T05:10", carrier: "UX", flightNumber: "42" },
    ],
  };
  return { id: "x", provider: "ignav", bookable: true, price: 513, currency: "USD", priceUsd: 513, outbound: leg, inbound: leg, ...over } as FlightResult;
}

describe("policyFor", () => {
  it("manual no hace nada solo", () => {
    expect(Object.values(policyFor("manual")).some(Boolean)).toBe(false);
  });
  it("asistido suelta solo lo gratis; lo que gasta sigue con propuesta", () => {
    expect(policyFor("assisted")).toEqual({ autoPriceContext: true, autoRecommend: true, autoSearch: false, autoVerify: false });
  });
  it("automático también busca y verifica", () => {
    expect(policyFor("auto")).toEqual({ autoPriceContext: true, autoRecommend: true, autoSearch: true, autoVerify: true });
  });
});

describe("parseAutonomy", () => {
  it("un valor roto cae al default", () => {
    expect(parseAutonomy("yolo")).toBe("assisted");
    expect(parseAutonomy(null)).toBe("assisted");
    expect(parseAutonomy("auto")).toBe("auto");
  });
});

describe("offerQuestions", () => {
  it("una tarifa reservable ida y vuelta admite las cuatro", () => {
    expect(offerQuestions(flight()).every((q) => q.unavailable === null)).toBe(true);
  });
  it("una de referencia no se verifica ni se compara por mercado; solo ida no se separa", () => {
    const qs = offerQuestions(flight({ bookable: false, inbound: undefined }));
    expect(qs.filter((q) => q.unavailable === null).map((q) => q.kind)).toEqual(["price-context"]);
  });
});

describe("offerTag", () => {
  it("vuelo, ruta completa y precio", () => {
    expect(offerTag(flight())).toBe("AR 1551 · COR→MAD · US$ 513");
  });
});
