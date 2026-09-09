import { describe, expect, it } from "vitest";
import { routeGridChat } from "./gridChat";
import type { GridOption } from "./explainGrid";

const opts: GridOption[] = [
  { departureDate: "2026-10-12", returnDate: "2026-10-19", nights: 7, priceUsd: 1556, stops: 0, durationMinutes: 1135, confidence: "confirmed" },
  { departureDate: "2026-10-13", returnDate: "2026-10-24", nights: 11, priceUsd: 1796, stops: 0, durationMinutes: 1005, confidence: "confirmed" },
];

describe("routeGridChat — sin LLM (fallback determinista)", () => {
  it("pedido de explorar → deploy_bot", async () => {
    const r = await routeGridChat("MAD", opts, "buscá algo más barato en todo el mes");
    expect(r.action).toBe("deploy_bot");
    expect(r.source).toBe("fallback");
  });

  it("'probá otros aeropuertos' → deploy_bot", async () => {
    const r = await routeGridChat("MAD", opts, "probá otros aeropuertos");
    expect(r.action).toBe("deploy_bot");
  });

  it("pregunta común → answer con la plantilla", async () => {
    const r = await routeGridChat("MAD", opts, "¿qué me conviene?");
    expect(r.action).toBe("answer");
    expect(r.text).toContain("2026-10-12");
  });

  it("grilla VACÍA + pedido de explorar → deploy_bot (recuperación)", async () => {
    const r = await routeGridChat("MAD", [], "explorá con el bot");
    expect(r.action).toBe("deploy_bot");
  });
});

describe("routeGridChat — con LLM", () => {
  it("LLM devuelve deploy_bot", async () => {
    const llm = async () => JSON.stringify({ action: "deploy_bot", text: "Despliego el bot para explorar el mes." });
    const r = await routeGridChat("MAD", opts, "explorá más", llm);
    expect(r.action).toBe("deploy_bot");
    expect(r.source).toBe("ai");
  });

  it("LLM answer con números válidos → ai", async () => {
    const llm = async () => JSON.stringify({ action: "answer", text: "Conviene el 2026-10-12 por 7 noches: US$1556, directo." });
    const r = await routeGridChat("MAD", opts, "¿cuál conviene?", llm);
    expect(r.action).toBe("answer");
    expect(r.source).toBe("ai");
  });

  it("LLM answer que inventa un número → cae al fallback", async () => {
    const llm = async () => JSON.stringify({ action: "answer", text: "Hay una opción a US$999 buenísima." });
    const r = await routeGridChat("MAD", opts, "¿cuál conviene?", llm);
    expect(r.source).toBe("fallback");
  });

  it("LLM con JSON roto → fallback", async () => {
    const llm = async () => "no es json";
    const r = await routeGridChat("MAD", opts, "¿qué me conviene?", llm);
    expect(r.source).toBe("fallback");
    expect(r.action).toBe("answer");
  });
});
