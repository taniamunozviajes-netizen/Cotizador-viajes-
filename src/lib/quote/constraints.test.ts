import { describe, expect, it } from "vitest";
import { flight } from "./v2/fixtures";
import {
  applyWeekdayPhrase,
  constraintChips,
  flightExclusion,
  isExcludedDate,
  parseWeekdayPhrase,
  weekdayOf,
} from "./constraints";
import type { QuoteIntent } from "./session";

describe("parseWeekdayPhrase", () => {
  it("salida negada", () => {
    expect(parseWeekdayPhrase("el cliente no puede salir un domingo").departure).toEqual([0]);
    expect(parseWeekdayPhrase("No puede salir los sábados ni los domingos").departure).toEqual([6, 0]);
    expect(parseWeekdayPhrase("que no viaje el fin de semana").departure).toEqual([6, 0]);
    expect(parseWeekdayPhrase("sin salidas el lunes").departure).toEqual([1]);
  });

  it("vuelta negada", () => {
    const p = parseWeekdayPhrase("no puede volver un miércoles");
    expect(p.return).toEqual([3]);
    expect(p.departure).toEqual([]);
  });

  it("habilitar de nuevo", () => {
    expect(parseWeekdayPhrase("sí puede salir el domingo").allowDeparture).toEqual([0]);
  });

  it("frases sin días no dan señal", () => {
    const p = parseWeekdayPhrase("no puede salir muy temprano");
    expect(p.departure).toEqual([]);
    expect(parseWeekdayPhrase("sin escalas").departure).toEqual([]);
  });

  it("la lista se corta en la primera palabra ajena", () => {
    expect(parseWeekdayPhrase("no puede salir el domingo porque trabaja el lunes").departure).toEqual([0]);
  });
});

describe("applyWeekdayPhrase", () => {
  it("acumula, habilita y limpia", () => {
    let k = applyWeekdayPhrase({}, parseWeekdayPhrase("no sale domingo"));
    expect(k.excludeDepartureWeekdays).toEqual([0]);
    k = applyWeekdayPhrase(k, parseWeekdayPhrase("tampoco puede salir el sábado"));
    expect(k.excludeDepartureWeekdays).toEqual([0, 6]);
    k = applyWeekdayPhrase(k, parseWeekdayPhrase("sí puede salir el domingo"));
    expect(k.excludeDepartureWeekdays).toEqual([6]);
    k = applyWeekdayPhrase(k, parseWeekdayPhrase("sí puede salir el sábado"));
    expect(k.excludeDepartureWeekdays).toBeUndefined();
  });
});

describe("fechas y vuelos", () => {
  it("weekdayOf e isExcludedDate", () => {
    expect(weekdayOf("2026-09-20")).toBe(0); // domingo
    expect(weekdayOf("2026-09-20T08:15")).toBe(0);
    expect(isExcludedDate("2026-09-20", [0])).toBe(true);
    expect(isExcludedDate("2026-09-21", [0])).toBe(false);
    expect(isExcludedDate("2026-09-20", undefined)).toBe(false);
  });

  it("flightExclusion por salida o vuelta", () => {
    const f = flight(); // sale dom 20 sep, vuelve dom 27 sep
    expect(flightExclusion(f, { excludeDepartureWeekdays: [0] })).toBe("sale un domingo");
    expect(flightExclusion(f, { excludeReturnWeekdays: [0] })).toBe("vuelve un domingo");
    expect(flightExclusion(f, { excludeDepartureWeekdays: [1] })).toBeNull();
    expect(flightExclusion(f, undefined)).toBeNull();
  });
});

describe("constraintChips", () => {
  it("chips en orden y remove quita solo la suya", () => {
    const intent: QuoteIntent = {
      preferences: {
        weights: { price: 50, duration: 15, stops: 15, schedule: 10, hotel: 10, risk: 0 },
        constraints: { excludeDepartureWeekdays: [0, 6], budgetUsdMax: 4000, maxStops: 0, noOvernight: true },
      },
    };
    const chips = constraintChips(intent);
    expect(chips.map((c) => c.label)).toEqual(["no sale fin de semana", "≤ US$ 4.000", "solo directos", "sin nocturnos"]);
    const patch = chips[0].remove(intent);
    expect(patch.preferences?.constraints).toEqual({ budgetUsdMax: 4000, maxStops: 0, noOvernight: true });
    expect(patch.preferences?.weights).toEqual(intent.preferences?.weights);
    expect(constraintChips({})).toEqual([]);
  });
});
