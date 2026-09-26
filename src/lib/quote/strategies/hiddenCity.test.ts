import { describe, expect, it } from "vitest";
import { detectHiddenCity, hiddenCityEnabled, hiddenStopIndex } from "./hiddenCity";
import type { FlightResult, FlightSegment } from "@/lib/flights/types";

function seg(from: string, to: string): FlightSegment {
  return { from, to, carrier: "IB", flightNumber: "1", departsAt: "2026-11-10T12:00", arrivesAt: "2026-11-11T05:00" };
}

function offer(id: string, price: number, route: string[], inbound = false): FlightResult {
  const segments = route.slice(1).map((to, i) => seg(route[i], to));
  const leg = { carrier: "IB", durationMinutes: 700, stops: segments.length - 1, segments };
  return {
    id, provider: "ignav", bookable: true, ignavId: id, price, priceUsd: price, currency: "USD",
    outbound: leg, inbound: inbound ? leg : null, bookingUrl: "",
  };
}

describe("hiddenCity", () => {
  it("flag apagado por defecto", () => {
    expect(hiddenCityEnabled({})).toBe(false);
    expect(hiddenCityEnabled({ SKIPLAGGING_ENABLED: "true" })).toBe(true);
  });

  it("detecta el destino como escala, no como final", () => {
    expect(hiddenStopIndex(offer("a", 1, ["EZE", "MAD", "FCO"]), "MAD")).toBe(0);
    expect(hiddenStopIndex(offer("b", 1, ["EZE", "GRU", "MAD"]), "MAD")).toBe(-1);
    // Con vuelta no aplica: saltear un tramo cancela el resto del ticket.
    expect(hiddenStopIndex(offer("c", 1, ["EZE", "MAD", "FCO"], true), "MAD")).toBe(-1);
  });

  it("nunca vendible, con riesgo alto y ahorro contra el directo", () => {
    const [s, ...rest] = detectHiddenCity({
      destination: "MAD",
      directUsd: 900,
      candidates: [
        offer("ok", 700, ["EZE", "MAD", "FCO"]),
        offer("poco", 880, ["EZE", "MAD", "LIS"]),   // ahorra 20 < 50
        offer("normal", 600, ["EZE", "GRU", "MAD"]), // no es hidden-city
      ],
    });
    expect(rest).toHaveLength(0);
    expect(s.kind).toBe("hidden-city");
    expect(s.sellable).toBe(false);
    expect(s.savingUsd).toBe(-200);
    expect(s.risks.map((r) => r.code)).toContain("hidden-city");
  });

  it("sin tarifa directa no hay ahorro que medir", () => {
    expect(detectHiddenCity({ destination: "MAD", directUsd: null, candidates: [offer("a", 1, ["EZE", "MAD", "FCO"])] })).toEqual([]);
  });
});
