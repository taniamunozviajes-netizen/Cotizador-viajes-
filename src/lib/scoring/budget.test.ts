import { describe, expect, it } from "vitest";
import { budgetLabel, payingPaxOf, totalBudgetProfile, totalBudgetUsd } from "./budget";
import { score } from "./engine";
import { DEFAULT_WEIGHTS } from "./weights";
import type { ScoreCandidate } from "./types";
import { heuristicProfile } from "@/lib/ai/parseBrief";

const c = (id: string, priceUsd: number): ScoreCandidate => ({
  id, priceUsd, durationMinutes: 600, stops: 1, overnight: false, selfTransfer: false,
});

describe("presupuesto total vs por persona (H9)", () => {
  it("pasajeros que pagan: los bebés en brazos no cuentan", () => {
    expect(payingPaxOf({ adults: 2, children: 1, infantsInSeat: 0, infantsOnLap: 1 })).toBe(3);
    expect(payingPaxOf(undefined)).toBe(1);
  });

  it("por persona se compara como total del grupo; ausente = total (lo de siempre)", () => {
    expect(totalBudgetUsd({ budgetUsdMax: 1500, budgetPer: "person" }, 2)).toBe(3000);
    expect(totalBudgetUsd({ budgetUsdMax: 1500 }, 2)).toBe(1500);
    expect(totalBudgetUsd({}, 2)).toBeNull();
  });

  it("el motor ya no descarta un vuelo de US$ 2.800 para 2 con 'hasta 1.500 por persona'", () => {
    const profile = { weights: { ...DEFAULT_WEIGHTS }, constraints: { budgetUsdMax: 1500, budgetPer: "person" as const } };
    const r = score([c("ok", 2800), c("caro", 3200)], profile, { payingPax: 2 });
    expect(r.ranked.map((x) => x.candidate.id)).toEqual(["ok"]);
    // Sin pax (o con 1) el presupuesto por persona es igual al total.
    expect(score([c("ok", 2800)], profile).consideredCount).toBe(0);
  });

  it("totalBudgetProfile no toca un perfil sin presupuesto por persona", () => {
    const p = { weights: { ...DEFAULT_WEIGHTS }, constraints: { budgetUsdMax: 900 } };
    expect(totalBudgetProfile(p, 3)).toBe(p);
  });

  it("etiqueta para chips", () => {
    expect(budgetLabel({ budgetUsdMax: 1500, budgetPer: "person" })).toBe(`≤ US$ ${(1500).toLocaleString("es-AR")} por persona`);
    expect(budgetLabel({})).toBeNull();
  });

  it("la interpretación lee 'por persona' de forma determinista", () => {
    expect(heuristicProfile("hasta USD 1500 por persona").constraints).toMatchObject({ budgetUsdMax: 1500, budgetPer: "person" });
    expect(heuristicProfile("hasta USD 3000").constraints?.budgetPer).toBeUndefined();
  });
});
