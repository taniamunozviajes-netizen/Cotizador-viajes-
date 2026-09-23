import { describe, it, expect } from "vitest";
import { nextClarification } from "./clarify";
import type { QuoteIntent } from "@/lib/quote/session";

describe("nextClarification", () => {
  it("pide fecha si falta", () => {
    const c = nextClarification({ route: { origins: ["EZE"], destinations: ["MAD"] } });
    expect(c?.field).toBe("date");
  });

  it("pide origen si falta (con fecha puesta)", () => {
    const c = nextClarification({
      route: { origins: [], destinations: ["MAD"] },
      dateWindow: { start: "2026-11-01", windowDays: 30 },
    });
    expect(c?.field).toBe("origin");
  });

  it("pide presupuesto al comparar 2+ destinos sin tope", () => {
    const c = nextClarification({
      route: { origins: ["EZE"], destinations: ["MAD", "BCN"] },
      dateWindow: { start: "2026-11-01", windowDays: 30 },
    });
    expect(c?.field).toBe("budget");
  });

  it("pide prioridad si no hay señal de preferencia", () => {
    const c = nextClarification({
      route: { origins: ["EZE"], destinations: ["MAD"] },
      dateWindow: { start: "2026-11-01", windowDays: 30 },
    });
    expect(c?.field).toBe("priority");
  });

  it("no repregunta si hay presupuesto y ruta/fecha completas", () => {
    const intent: QuoteIntent = {
      route: { origins: ["EZE"], destinations: ["MAD"] },
      dateWindow: { start: "2026-11-01", windowDays: 30 },
      preferences: { weights: { price: 60, duration: 15, stops: 15, schedule: 10, hotel: 0, risk: 0 }, constraints: { budgetUsdMax: 4000 } },
    };
    expect(nextClarification(intent)).toBeNull();
  });
});
