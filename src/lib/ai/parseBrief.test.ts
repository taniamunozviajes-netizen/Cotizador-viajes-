import { describe, expect, it } from "vitest";
import { heuristicProfile, parseBrief } from "./parseBrief";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";

describe("heuristicProfile", () => {
  it("'barato' sube el peso de precio", () => {
    const p = heuristicProfile("Que sea lo más barato posible");
    expect(p.weights.price).toBeGreaterThan(DEFAULT_WEIGHTS.price);
  });

  it("'directo' fija maxStops 0 y sube escalas", () => {
    const p = heuristicProfile("Prefiere un vuelo directo");
    expect(p.constraints?.maxStops).toBe(0);
    expect(p.weights.stops).toBeGreaterThan(DEFAULT_WEIGHTS.stops);
  });

  it("'15 horas en una escala' fija maxLayoverHours", () => {
    const p = heuristicProfile("No quiere pasar 15 horas en una escala");
    expect(p.constraints?.maxLayoverHours).toBe(15);
  });

  it("'escalas largas' sin número usa un tope razonable", () => {
    const p = heuristicProfile("Nada de escalas largas");
    expect(p.constraints?.maxLayoverHours).toBe(6);
  });

  it("presupuesto en USD", () => {
    expect(heuristicProfile("hasta 800 dólares").constraints?.budgetUsdMax).toBe(800);
    expect(heuristicProfile("presupuesto USD 1200").constraints?.budgetUsdMax).toBe(1200);
  });

  it("nocturno / autoconexión", () => {
    const p = heuristicProfile("sin vuelos nocturnos ni autoconexión");
    expect(p.constraints?.noOvernight).toBe(true);
    expect(p.constraints?.noSelfTransfer).toBe(true);
  });

  it("brief combinado (ejemplo de la sesión)", () => {
    const p = heuristicProfile("Quiero algo barato, pero no quiero pasar 15 horas en una escala");
    expect(p.weights.price).toBeGreaterThan(DEFAULT_WEIGHTS.price);
    expect(p.constraints?.maxLayoverHours).toBe(15);
  });
});

describe("parseBrief", () => {
  it("sin LLM → heurística", async () => {
    const r = await parseBrief("lo más barato");
    expect(r.source).toBe("heuristic");
    expect(r.profile.weights.price).toBeGreaterThan(DEFAULT_WEIGHTS.price);
  });

  it("LLM con JSON válido → source ai, aplica los pesos", async () => {
    const json = '{"weights":{"price":70,"stops":20},"constraints":{"maxStops":1}}';
    const r = await parseBrief("prioriza precio", async () => json);
    expect(r.source).toBe("ai");
    expect(r.profile.weights.price).toBe(70);
    expect(r.profile.weights.stops).toBe(20);
    expect(r.profile.constraints?.maxStops).toBe(1);
    expect(r.profile.weights.duration).toBe(DEFAULT_WEIGHTS.duration); // no tocado
  });

  it("LLM con JSON envuelto en ruido → lo extrae", async () => {
    const noisy = 'Claro:\n```json\n{"constraints":{"noOvernight":true}}\n```';
    const r = await parseBrief("sin nocturnos", async () => noisy);
    expect(r.source).toBe("ai");
    expect(r.profile.constraints?.noOvernight).toBe(true);
  });

  it("LLM con basura no-JSON → cae a heurística", async () => {
    const r = await parseBrief("directo", async () => "no tengo idea");
    expect(r.source).toBe("heuristic");
    expect(r.profile.constraints?.maxStops).toBe(0);
  });

  it("LLM que lanza → heurística", async () => {
    const r = await parseBrief("barato", async () => {
      throw new Error("timeout");
    });
    expect(r.source).toBe("heuristic");
  });
});
