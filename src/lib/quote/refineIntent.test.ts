import { describe, expect, it } from "vitest";
import { refineIntent } from "./refineIntent";
import type { QuoteIntent } from "./session";

const base: QuoteIntent = {
  route: { origins: ["COR"], destinations: ["MAD", "BCN"] },
  dateWindow: { start: "2026-10-10", windowDays: 30 },
  nightsRange: { min: 7, max: 10 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
  preferences: { weights: { price: 50, duration: 15, stops: 15, schedule: 10, hotel: 10, risk: 0 }, constraints: {} },
};

describe("refineIntent — presupuesto", () => {
  it("'bajá a USD 4000' setea budgetUsdMax", () => {
    const r = refineIntent(base, "bajá a USD 4000");
    expect(r.understood).toBe(true);
    expect(r.intent.preferences?.constraints?.budgetUsdMax).toBe(4000);
    expect(r.changes[0]).toContain("4000");
  });
  it("'presupuesto máximo 3500' también", () => {
    const r = refineIntent(base, "presupuesto máximo 3500");
    expect(r.intent.preferences?.constraints?.budgetUsdMax).toBe(3500);
  });
});

describe("refineIntent — escalas y filtros blandos", () => {
  it("'sin escalas' → maxStops 0", () => {
    const r = refineIntent(base, "sin escalas");
    expect(r.intent.preferences?.constraints?.maxStops).toBe(0);
  });
  it("'menos escalas' → maxStops 1", () => {
    const r = refineIntent(base, "quiero menos escalas");
    expect(r.intent.preferences?.constraints?.maxStops).toBe(1);
  });
  it("'sin escalas largas' → maxLayoverHours", () => {
    const r = refineIntent(base, "sacá las escalas largas");
    expect(r.intent.preferences?.constraints?.maxLayoverHours).toBe(4);
  });
  it("'sin nocturnos' y 'sin autoconexión'", () => {
    expect(refineIntent(base, "sin nocturnos").intent.preferences?.constraints?.noOvernight).toBe(true);
    expect(refineIntent(base, "sin autoconexión").intent.preferences?.constraints?.noSelfTransfer).toBe(true);
  });
  it("preserva constraints previas al agregar una nueva", () => {
    const withBudget: QuoteIntent = {
      ...base,
      preferences: { weights: base.preferences!.weights, constraints: { budgetUsdMax: 5000 } },
    };
    const r = refineIntent(withBudget, "sin escalas");
    expect(r.intent.preferences?.constraints?.budgetUsdMax).toBe(5000);
    expect(r.intent.preferences?.constraints?.maxStops).toBe(0);
  });
});

describe("refineIntent — noches y fechas", () => {
  it("'5 a 7 noches' ajusta el rango", () => {
    const r = refineIntent(base, "mejor 5 a 7 noches");
    expect(r.intent.nightsRange).toEqual({ min: 5, max: 7 });
  });
  it("'una semana antes' adelanta la salida", () => {
    const r = refineIntent(base, "y si salgo una semana antes");
    expect(r.intent.dateWindow?.start).toBe("2026-10-03");
  });
  it("'3 días después' corre la salida", () => {
    const r = refineIntent(base, "salgo 3 días después");
    expect(r.intent.dateWindow?.start).toBe("2026-10-13");
  });
  it("'ventana 45 días' fija la ventana", () => {
    const r = refineIntent(base, "ventana 45 días");
    expect(r.intent.dateWindow?.windowDays).toBe(45);
  });
});

describe("refineIntent — destinos y precio", () => {
  it("'sacá BCN' quita el destino", () => {
    const r = refineIntent(base, "sacá BCN");
    expect(r.intent.route?.destinations).toEqual(["MAD"]);
  });
  it("'sumá FCO' agrega el destino", () => {
    const r = refineIntent(base, "sumá FCO");
    expect(r.intent.route?.destinations).toEqual(["MAD", "BCN", "FCO"]);
  });
  it("'más barato' sube el peso de precio", () => {
    const r = refineIntent(base, "más barato");
    expect(r.intent.preferences?.weights.price).toBe(70);
  });
});

describe("refineIntent — no entendido", () => {
  it("frase sin patrón → understood false, intent intacto", () => {
    const r = refineIntent(base, "hola qué tal");
    expect(r.understood).toBe(false);
    expect(r.changes).toHaveLength(0);
    expect(r.intent.nightsRange).toEqual(base.nightsRange);
  });
  it("varias instrucciones a la vez", () => {
    const r = refineIntent(base, "bajá a USD 4000 y sin escalas");
    expect(r.changes.length).toBe(2);
    expect(r.intent.preferences?.constraints?.budgetUsdMax).toBe(4000);
    expect(r.intent.preferences?.constraints?.maxStops).toBe(0);
  });
});

describe("refineIntent — días de la semana (F3)", () => {
  it("'el cliente no puede salir un domingo' excluye domingo de salida", () => {
    const r = refineIntent(base, "el cliente no puede salir un domingo");
    expect(r.understood).toBe(true);
    expect(r.intent.preferences?.constraints?.excludeDepartureWeekdays).toEqual([0]);
    expect(r.changes).toContain("no sale domingo");
    // conserva lo demás
    expect(r.intent.route).toEqual(base.route);
  });
  it("acumula y vuelve a habilitar", () => {
    const a = refineIntent(base, "no puede volver ni sábado ni domingo");
    expect(a.intent.preferences?.constraints?.excludeReturnWeekdays).toEqual([0, 6]);
    const b = refineIntent(a.intent, "sí puede volver el domingo");
    expect(b.intent.preferences?.constraints?.excludeReturnWeekdays).toEqual([6]);
  });
});
