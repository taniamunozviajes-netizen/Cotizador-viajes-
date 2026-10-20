import { describe, expect, it } from "vitest";
import { intentDiff, refineIntent } from "./refineIntent";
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

describe("refineIntent — cobertura: nada de números sin interpretar (H1)", () => {
  const MAR: QuoteIntent = { ...base, dateWindow: { start: "2027-03-15", windowDays: 17 } };
  const TODAY = { today: "2026-10-20" };

  it("'salir el 10, 11 o 12 y volver entre 15 y 20 días después' → 3 salidas × 15–20 noches, sin correr la fecha", () => {
    const r = refineIntent(MAR, "Compará salir el 10, 11 o 12 y volver entre 15 y 20 días después", TODAY);
    expect(r.understood).toBe(true);
    expect(r.intent.dateWindow).toEqual({ start: "2027-03-10", windowDays: 3 });
    expect(r.intent.nightsRange).toEqual({ min: 15, max: 20 });
    expect(r.changes.join(" ")).not.toContain("corrida");
    expect(r.needsConfirmation).toBe(true);
    expect(r.affectsSearch).toBe(true);
  });

  it("un número suelto deja la frase sin aplicar y lo reconocido como 'partial'", () => {
    const r = refineIntent(MAR, "salir el 15 de abril y volver el 30", TODAY);
    expect(r.understood).toBe(false);
    expect(r.unparsed).toEqual(["30"]);
    expect(r.intent).toBe(MAR);
    expect(r.partial?.intent.dateWindow).toEqual({ start: "2027-04-15", windowDays: 1 });
  });

  it("una fecha dd/mm que no se interpreta no se aplica", () => {
    const r = refineIntent(MAR, "sin escalas y salida 12/03", TODAY);
    expect(r.understood).toBe(false);
    expect(r.unparsed).toEqual(["12/03"]);
    expect(r.partial?.changes).toEqual(["solo vuelos directos"]);
  });

  it("'probá abril' → todo abril del año que viene; conserva el resto y pide confirmación", () => {
    const r = refineIntent(MAR, "Ahora probá abril", TODAY);
    expect(r.intent.dateWindow).toEqual({ start: "2027-04-01", windowDays: 30 });
    expect(r.intent.nightsRange).toEqual(base.nightsRange);
    expect(r.intent.route).toEqual(base.route);
    expect(r.needsConfirmation).toBe(true);
  });

  it("el mes en curso arranca hoy, no el 1.º", () => {
    const r = refineIntent(MAR, "en octubre", TODAY);
    expect(r.intent.dateWindow).toEqual({ start: "2026-10-20", windowDays: 12 });
  });

  it("'3 días después' sigue siendo correr la salida (y pide confirmación)", () => {
    const r = refineIntent(base, "salgo 3 días después");
    expect(r.intent.dateWindow?.start).toBe("2026-10-13");
    expect(r.needsConfirmation).toBe(true);
  });
});

describe("refineIntent — preferencia vs restricción (H2)", () => {
  it("'priorizá directos, pero mostrame con escalas si ahorra' sube el peso, no filtra", () => {
    const r = refineIntent(base, "Priorizá directos, pero mostrame con escalas si ahorra");
    expect(r.understood).toBe(true);
    expect(r.intent.preferences?.constraints?.maxStops).toBeUndefined();
    expect(r.intent.preferences?.weights.stops).toBe(35);
    expect(r.affectsSearch).toBe(false);
  });

  it("el matiz levanta un 'solo directos' anterior", () => {
    const strict = refineIntent(base, "sin escalas").intent;
    const r = refineIntent(strict, "mejor directos si se puede");
    expect(r.intent.preferences?.constraints?.maxStops).toBeNull();
  });

  it("'sin escalas' a secas sigue siendo un filtro", () => {
    expect(refineIntent(base, "sin escalas").intent.preferences?.constraints?.maxStops).toBe(0);
  });
});

describe("refineIntent — presupuesto, pasajeros y origen", () => {
  it("'solo ≤ US$ 1500 por persona' → presupuesto por persona, sin búsqueda nueva", () => {
    const r = refineIntent(base, "Mostrame solo ≤ US$ 1500 por persona");
    expect(r.intent.preferences?.constraints).toMatchObject({ budgetUsdMax: 1500, budgetPer: "person" });
    expect(r.affectsSearch).toBe(false);
    expect(r.needsConfirmation).toBe(false);
  });

  it("'hasta USD 1.500' entiende el separador de miles", () => {
    expect(refineIntent(base, "hasta USD 1.500").intent.preferences?.constraints?.budgetUsdMax).toBe(1500);
  });

  it("'para 3 adultos' y 'dos adultos y un niño' cambian los pasajeros sin confirmación", () => {
    expect(refineIntent(base, "para 3 adultos").intent.passengers).toMatchObject({ adults: 3, children: 0 });
    const r = refineIntent(base, "dos adultos y un niño");
    expect(r.intent.passengers).toMatchObject({ adults: 2, children: 1 });
    expect(r.affectsSearch).toBe(true);
    expect(r.needsConfirmation).toBe(false);
  });

  it("'cambiá el origen a Córdoba' propone COR con confirmación", () => {
    const r = refineIntent({ ...base, route: { origins: ["EZE"], destinations: ["MAD"] } }, "cambiá el origen a Córdoba");
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
    expect(r.needsConfirmation).toBe(true);
  });

  it("'desde lo más barato' no es un origen", () => {
    const r = refineIntent(base, "ordená desde lo más barato");
    expect(r.intent.route).toEqual(base.route);
    expect(r.changes).toEqual(["prioriza más el precio"]);
  });

  it("un origen explícito que no se reconoce no se aplica", () => {
    const r = refineIntent(base, "cambiá el origen a Springfield");
    expect(r.understood).toBe(false);
    expect(r.unparsed).toEqual(["springfield"]);
  });
});

describe("intentDiff", () => {
  it("una línea por cambio, legible", () => {
    const after: QuoteIntent = { ...base, dateWindow: { start: "2027-04-01", windowDays: 30 }, route: { origins: ["TUC"], destinations: ["MAD", "BCN"] } };
    expect(intentDiff(base, after)).toEqual(["Origen: COR → TUC", "Salida: 10/10/26 – 08/11/26 → 01/04/27 – 30/04/27"]);
  });
});
