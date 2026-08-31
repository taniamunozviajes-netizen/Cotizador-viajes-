import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCORE_WEIGHTS,
  flightQualityOf,
  isOvernight,
  scoreCell,
  type ScoreWeights,
} from "./cellQuality";
import type { FlightLeg, FlightResult } from "./types";

function leg(partial: Partial<FlightLeg> & { segments?: FlightLeg["segments"] }): FlightLeg {
  return {
    carrier: "AA",
    durationMinutes: partial.durationMinutes ?? 600,
    stops: partial.stops ?? 0,
    segments: partial.segments ?? [],
  };
}

function seg(departsAt: string, arrivesAt: string) {
  return { from: "EZE", to: "MIA", departsAt, arrivesAt, carrier: "AA" };
}

describe("isOvernight", () => {
  it("detecta cruce de día (llega al día siguiente)", () => {
    expect(isOvernight(leg({ segments: [seg("2027-03-10T22:10:00", "2027-03-11T06:30:00")] }))).toBe(true);
  });
  it("mismo día = no overnight", () => {
    expect(isOvernight(leg({ segments: [seg("2027-03-10T08:00:00", "2027-03-10T17:00:00")] }))).toBe(false);
  });
  it("sin segmentos = no overnight", () => {
    expect(isOvernight(leg({ segments: [] }))).toBe(false);
  });
});

function result(partial: Partial<FlightResult>): FlightResult {
  return {
    id: "r",
    provider: "ignav",
    bookable: true,
    ignavId: "ig",
    price: 500,
    currency: "USD",
    outbound: leg({ stops: 0, durationMinutes: 600, segments: [] }),
    inbound: leg({ stops: 0, durationMinutes: 600, segments: [] }),
    bookingUrl: "",
    ...partial,
  };
}

describe("flightQualityOf", () => {
  it("suma escalas y duración de ida+vuelta", () => {
    const q = flightQualityOf(
      result({
        outbound: leg({ stops: 1, durationMinutes: 700 }),
        inbound: leg({ stops: 0, durationMinutes: 650 }),
      }),
    );
    expect(q.stops).toBe(1);
    expect(q.durationMinutes).toBe(1350);
  });
  it("one-way (sin inbound) solo cuenta la ida", () => {
    const q = flightQualityOf(
      result({ outbound: leg({ stops: 2, durationMinutes: 800 }), inbound: null }),
    );
    expect(q.stops).toBe(2);
    expect(q.durationMinutes).toBe(800);
  });
  it("marca selfTransfer y overnight", () => {
    const q = flightQualityOf(
      result({
        requiresSelfTransfer: true,
        outbound: leg({ segments: [seg("2027-03-10T23:00:00", "2027-03-11T05:00:00")] }),
        inbound: null,
      }),
    );
    expect(q.selfTransfer).toBe(true);
    expect(q.overnight).toBe(true);
  });
});

describe("scoreCell", () => {
  const w: ScoreWeights = DEFAULT_SCORE_WEIGHTS;

  it("sin calidad, el score = precio", () => {
    expect(scoreCell(500, undefined, w)).toBe(500);
  });
  it("penaliza escalas", () => {
    expect(scoreCell(500, { stops: 2 }, w, null)).toBe(500 + 2 * w.stop);
  });
  it("penaliza autoconexión y overnight", () => {
    expect(scoreCell(500, { stops: 0, selfTransfer: true, overnight: true }, w, null)).toBe(
      500 + w.selfTransfer + w.overnight,
    );
  });
  it("penaliza exceso de duración por hora sobre el mínimo", () => {
    // 120 min por encima del mínimo (600) = 2 h → 2 * hourOverMin
    expect(scoreCell(500, { stops: 0, durationMinutes: 720 }, w, 600)).toBe(500 + 2 * w.hourOverMin);
  });
  it("una barata pero mala puede perder contra una un poco más cara y directa", () => {
    // A: 598, 2 escalas + autoconexión; B: 620, directo sin nada.
    const a = scoreCell(598, { stops: 2, selfTransfer: true }, w, null);
    const b = scoreCell(620, { stops: 0, selfTransfer: false }, w, null);
    expect(b).toBeLessThan(a); // el "mejor vuelo" gana pese a ser más caro
  });
});
