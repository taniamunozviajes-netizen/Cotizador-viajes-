import { describe, expect, it } from "vitest";
import { heuristicIntent, parseIntent } from "./parseIntent";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";

/** Reloj fijo: los ejemplos usan octubre de 2026 y no deben vencer con el calendario real. */
const TEST_TODAY = "2026-10-01";

const FULL_BRIEF =
  "Córdoba a Madrid, 2 adultos, entre el 10 y 15 de octubre, 7 a 10 noches, barato sin escalas largas, ~USD 5000";

describe("heuristicIntent", () => {
  it("extrae pax, noches y presupuesto del brief", () => {
    const r = heuristicIntent("2 adultos y 1 niño, entre 7 y 10 noches, hasta USD 5000");
    expect(r.source).toBe("heuristic");
    expect(r.intent.passengers).toEqual({
      adults: 2,
      children: 1,
      infantsInSeat: 0,
      infantsOnLap: 0,
    });
    expect(r.intent.nightsRange).toEqual({ min: 7, max: 10 });
    expect(r.intent.preferences?.constraints?.budgetUsdMax).toBe(5000);
  });

  it("noches en singular ('10 noches')", () => {
    const r = heuristicIntent("quiero 10 noches");
    expect(r.intent.nightsRange).toEqual({ min: 10, max: 10 });
  });

  it("toma pares de IATA EXPLÍCITOS en mayúscula", () => {
    const r = heuristicIntent("COR a MAD en octubre");
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
  });

  it("ignora códigos de moneda como IATA y mapea nombres de ciudad (Fase 2)", () => {
    const r = heuristicIntent("Cordoba a Madrid, ~USD 5000");
    // "USD" NO es un origen; los nombres de ciudad se resuelven por diccionario.
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
    expect(r.intent.preferences?.constraints?.budgetUsdMax).toBe(5000);
  });

  it("sin fecha ISO ni ciudades conocidas, no arma ruta", () => {
    const r = heuristicIntent("un viaje barato, 7 noches");
    expect(r.intent.route).toBeUndefined();
  });

  it("no inventa fechas relativas: sin fecha ISO → sin dateWindow", () => {
    const r = heuristicIntent("en octubre, 7 noches");
    expect(r.intent.dateWindow).toBeUndefined();
  });

  it("fecha ISO explícita se respeta", () => {
    const r = heuristicIntent("salgo 2026-10-10, 7 noches");
    expect(r.intent.dateWindow?.start).toBe("2026-10-10");
  });

  it("reusa heuristicProfile: 'barato' sube el peso de precio", () => {
    const r = heuristicIntent("lo más barato posible");
    expect(r.profile.weights.price).toBeGreaterThan(DEFAULT_WEIGHTS.price);
  });
});

describe("parseIntent", () => {
  it("sin LLM → heurística", async () => {
    const r = await parseIntent(FULL_BRIEF);
    expect(r.source).toBe("heuristic");
    expect(r.intent.nightsRange).toEqual({ min: 7, max: 10 });
  });

  it("LLM con JSON válido → source ai, arma la intención completa", async () => {
    const json = JSON.stringify({
      route: { origins: ["COR"], destinations: ["MAD"] },
      dateWindow: { start: "2026-10-10", windowDays: 6 },
      nightsRange: { min: 7, max: 10 },
      passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
      weights: { price: 60 },
      constraints: { budgetUsdMax: 5000 },
    });
    const r = await parseIntent(FULL_BRIEF, async () => json, { today: TEST_TODAY });
    expect(r.source).toBe("ai");
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
    expect(r.intent.dateWindow).toEqual({ start: "2026-10-10", windowDays: 6 });
    expect(r.intent.nightsRange).toEqual({ min: 7, max: 10 });
    expect(r.intent.passengers?.adults).toBe(2);
    expect(r.profile.weights.price).toBe(60);
    expect(r.profile.constraints?.budgetUsdMax).toBe(5000);
    expect(r.intent.preferences).toBe(r.profile);
  });

  it("pedido ABIERTO: LLM manda windowDays 0 → NO degrada a heurística, normaliza a 30", async () => {
    // Regresión: Kimi devuelve windowDays 0 en pedidos sin fecha de fin ('desde el 10').
    // Antes el schema (min 1) lo rechazaba y toda la interpretación caía a heurística.
    const json = JSON.stringify({
      route: { origins: ["COR"], destinations: ["MAD", "BCN"] },
      dateWindow: { start: "2026-10-10", windowDays: 0 },
      nightsRange: { min: 7, max: 10 },
    });
    const r = await parseIntent("COR a MAD y BCN, desde el 10 de octubre, 7 a 10 noches", async () => json, { today: TEST_TODAY });
    expect(r.source).toBe("ai");
    expect(r.intent.dateWindow).toEqual({ start: "2026-10-10", windowDays: 30 });
    expect(r.intent.route?.destinations).toEqual(["MAD", "BCN"]);
  });

  it("LLM con JSON envuelto en ruido markdown → lo extrae", async () => {
    const noisy = 'Claro:\n```json\n{"route":{"origins":["EZE"],"destinations":["MIA"]}}\n```';
    const r = await parseIntent("Buenos Aires a Miami", async () => noisy);
    expect(r.source).toBe("ai");
    expect(r.intent.route?.origins).toEqual(["EZE"]);
  });

  it("LLM con basura no-JSON → cae a heurística", async () => {
    const r = await parseIntent("COR a MAD", async () => "no tengo idea");
    expect(r.source).toBe("heuristic");
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
  });

  it("reintenta: la 1ª llamada falla, la 2ª responde → source ai", async () => {
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls === 1) throw new Error("timeout transitorio");
      return JSON.stringify({ route: { origins: ["COR"], destinations: ["MAD"] } });
    };
    const r = await parseIntent("COR a MAD", flaky);
    expect(calls).toBe(2);
    expect(r.source).toBe("ai");
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
  });

  it("LLM que lanza → heurística", async () => {
    const r = await parseIntent("2 adultos, 7 noches", async () => {
      throw new Error("timeout");
    });
    expect(r.source).toBe("heuristic");
    expect(r.intent.passengers?.adults).toBe(2);
  });

  it("guarda de formato IATA: rechaza 'MADRID', el LLM inválido cae a heurística", async () => {
    const bad = JSON.stringify({ route: { origins: ["COR"], destinations: ["MADRID"] } });
    // "MADRID" no es 3 letras → Zod rechaza → fallback heurístico (que sí toma COR).
    const r = await parseIntent("COR a Madrid", async () => bad);
    expect(r.source).toBe("heuristic");
  });

  it("guarda de formato IATA: acepta 'MAD' (3 letras) y lo pasa a mayúscula", async () => {
    const good = JSON.stringify({ route: { origins: ["cor"], destinations: ["mad"] } });
    const r = await parseIntent("cordoba a madrid", async () => good);
    expect(r.source).toBe("ai");
    expect(r.intent.route).toEqual({ origins: ["COR"], destinations: ["MAD"] });
  });
});

describe("parseIntent — ruta incompleta del LLM", () => {
  const BRIEF = "Rio o Salvador, 2 adultos, desde el 20 de octubre, 7 a 10 noches, desde Cordoba";

  it("destinos vacíos → se completan con el diccionario de ciudades", async () => {
    const json = JSON.stringify({ route: { origins: ["COR"], destinations: [] }, nightsRange: { min: 7, max: 10 } });
    const r = await parseIntent(BRIEF, async () => json);
    expect(r.source).toBe("ai");
    expect(r.intent.route?.origins).toEqual(["COR"]);
    expect(r.intent.route?.destinations).toEqual(["GIG", "SSA"]);
  });

  it("lo que el LLM dio gana sobre el diccionario", async () => {
    const json = JSON.stringify({ route: { origins: ["COR"], destinations: ["SDU"] } });
    const r = await parseIntent(BRIEF, async () => json);
    expect(r.intent.route?.destinations).toEqual(["SDU"]);
  });
});

describe("futureStart", () => {
  it("una fecha pasada se corre a la próxima ocurrencia; el mes en curso arranca hoy", async () => {
    const { futureStart } = await import("./parseIntent");
    expect(futureStart("2025-11-01", "2026-09-26")).toBe("2026-11-01");
    expect(futureStart("2026-03-10", "2026-09-26")).toBe("2027-03-10");
    expect(futureStart("2026-09-01", "2026-09-26")).toBe("2026-09-26");
    expect(futureStart("2026-10-10", "2026-09-26")).toBe("2026-10-10");
  });
});
