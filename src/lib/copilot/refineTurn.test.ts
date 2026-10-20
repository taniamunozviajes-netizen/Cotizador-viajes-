import { describe, expect, it } from "vitest";
import { clarifyText, refineTurn } from "./refineTurn";
import { routeInput, sanitizeThread } from "./thread";
import type { QuoteIntent } from "@/lib/quote/session";

const MAR: QuoteIntent = {
  route: { origins: ["EZE"], destinations: ["MAD"] },
  dateWindow: { start: "2027-03-15", windowDays: 17 },
  nightsRange: { min: 7, max: 14 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};
const TODAY = { today: "2026-10-20" };

describe("refineTurn", () => {
  it("un cambio de fecha NUNCA se aplica directo: va como diff a confirmar", () => {
    const t = refineTurn(MAR, "Ahora probá abril", TODAY);
    expect(t.kind).toBe("confirm");
    if (t.kind !== "confirm") return;
    expect(t.patch).toEqual({ dateWindow: { start: "2027-04-01", windowDays: 30 } });
    expect(t.diff).toEqual(["Salida: 15/03/27 – 31/03/27 → 01/04/27 – 30/04/27"]);
    expect(t.needsSearch).toBe(true);
  });

  it("un filtro posterior se aplica directo y no pide volver a buscar", () => {
    const t = refineTurn(MAR, "hasta USD 1500 por persona", TODAY);
    expect(t.kind).toBe("applied");
    if (t.kind !== "applied") return;
    expect(t.patch.preferences?.constraints).toMatchObject({ budgetUsdMax: 1500, budgetPer: "person" });
    expect(t.needsSearch).toBe(false);
  });

  it("pasajeros: se aplica directo pero deja la búsqueda vieja", () => {
    const t = refineTurn(MAR, "para 3 adultos", TODAY);
    expect(t).toMatchObject({ kind: "applied", needsSearch: true });
  });

  it("algo sin interpretar → repregunta, con lo entendido como propuesta", () => {
    const t = refineTurn(MAR, "salir el 15 de abril y volver el 30", TODAY);
    expect(t.kind).toBe("clarify");
    if (t.kind !== "clarify") return;
    expect(t.partial?.patch).toEqual({ dateWindow: { start: "2027-04-15", windowDays: 1 } });
    expect(clarifyText(t)).toContain("“30”");
    expect(clarifyText(t)).toContain("no cambié nada");
  });

  it("una pregunta sin ajuste → none", () => {
    expect(refineTurn(MAR, "¿cuál conviene?", TODAY).kind).toBe("none");
  });
});

describe("routeInput — ajustes que antes se perdían (H3)", () => {
  const ctx = { intent: MAR, hasResearch: false, hasGrid: true, today: "2026-10-20" };
  it("cambio de mes, pasajeros y origen van a refine (no a grid-chat)", () => {
    expect(routeInput("Ahora probá abril", ctx)).toBe("refine");
    expect(routeInput("para 3 adultos", ctx)).toBe("refine");
    expect(routeInput("cambiá el origen a Córdoba", ctx)).toBe("refine");
  });
  it("una frase con algo reconocido y un número suelto va a refine (para repreguntar)", () => {
    expect(routeInput("sin escalas y salida 12/03", ctx)).toBe("refine");
  });
  it("una pregunta sigue yendo al análisis de la grilla", () => {
    expect(routeInput("¿qué me conviene?", ctx)).toBe("grid-chat");
  });
});

describe("sanitizeThread — propuesta de cambio del pedido", () => {
  it("conserva el diff y vence lo pendiente", () => {
    const t = sanitizeThread({
      entries: [
        {
          id: "p1",
          at: "2026-10-20T10:00:00.000Z",
          type: "proposal",
          title: "Cambiar el pedido",
          status: "pending",
          action: { kind: "apply_intent", patch: { dateWindow: { start: "2027-04-01", windowDays: 30 } }, diff: ["Salida: a → b", 3], needsSearch: true },
        },
      ],
    });
    expect(t?.entries[0]).toMatchObject({
      status: "dismissed",
      action: { kind: "apply_intent", diff: ["Salida: a → b"], needsSearch: true },
    });
  });
});
