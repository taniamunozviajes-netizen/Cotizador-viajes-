import { describe, expect, it, vi } from "vitest";
import {
  buildLadder,
  defaultNeighbors,
  runResearchDirector,
  type DirectorMove,
} from "./researchDirector";
import { ResearchBudget } from "./researchBudget";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { PreferenceProfile, ScoreCandidate } from "@/lib/scoring/types";
import type { PooledItinerary } from "./researchPool";
import type { QuoteIntent } from "./session";

const profile: PreferenceProfile = { weights: DEFAULT_WEIGHTS };

const monthIntent: QuoteIntent = {
  route: { origins: ["EZE"], destinations: ["MAD", "BCN"] },
  dateWindow: { start: "2026-10-10", windowDays: 30 },
  nightsRange: { min: 7, max: 10 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};

/** Itinerario confirmado sintético para un destino. */
function confirmed(id: string, destination: string, priceUsd: number): PooledItinerary {
  const candidate: ScoreCandidate = {
    id, priceUsd, durationMinutes: 700, stops: 0, overnight: false, selfTransfer: false, confidence: "confirmed",
  };
  return { destination, candidate, signature: id, display: { stops: 0, durationMinutes: 700 } };
}

function freshBudget(over: Partial<{ ignav: number; ms: number; dest: number }> = {}) {
  return new ResearchBudget({
    maxCallsByProvider: { ignav: over.ignav ?? 999 },
    maxWallClockMs: over.ms ?? 1_000_000,
    maxDestinations: over.dest ?? 3,
  });
}

describe("buildLadder — orden y palancas", () => {
  it("baseline primero (uno por destino)", () => {
    const ladder = buildLadder(monthIntent, "US", { maxDestinations: 2 });
    const firstTwo = ladder.slice(0, 2);
    expect(firstTwo.every((m) => m.lever === "baseline")).toBe(true);
    expect(firstTwo.map((m) => m.destination)).toEqual(["MAD", "BCN"]);
  });

  it("pos-sweep off por defecto (pendiente spike)", () => {
    const ladder = buildLadder(monthIntent, "US", { posMarket: "US" });
    expect(ladder.some((m) => m.lever === "pos-sweep")).toBe(false);
  });

  it("pos-sweep aparece si se habilita y el market difiere", () => {
    const ladder = buildLadder(monthIntent, "AR", { posSweepEnabled: true, posMarket: "US", maxDestinations: 2 });
    const pos = ladder.filter((m) => m.lever === "pos-sweep");
    expect(pos).toHaveLength(2);
    expect(pos.every((m) => m.market === "US")).toBe(true);
  });

  it("alt-airports usa vecinos (EZE→AEP)", () => {
    const ladder = buildLadder(monthIntent, "US", { maxDestinations: 1 });
    const alt = ladder.find((m) => m.lever === "alt-airports");
    expect(alt?.intent.route?.origins).toContain("AEP");
  });

  it("relax-filters solo si hay filtros blandos", () => {
    const withSoft: QuoteIntent = {
      ...monthIntent,
      preferences: { weights: DEFAULT_WEIGHTS, constraints: { noOvernight: true, budgetUsdMax: 5000 } },
    };
    const ladder = buildLadder(withSoft, "US", { maxDestinations: 1 });
    const relax = ladder.find((m) => m.lever === "relax-filters");
    expect(relax).toBeDefined();
    // Mantiene el duro (presupuesto), suelta el blando (nocturno).
    expect(relax?.intent.preferences?.constraints?.budgetUsdMax).toBe(5000);
    expect(relax?.intent.preferences?.constraints?.noOvernight).toBeUndefined();
    // Sin blandos, no hay palanca relax.
    const ladder2 = buildLadder(monthIntent, "US");
    expect(ladder2.some((m) => m.lever === "relax-filters")).toBe(false);
  });
});

describe("defaultNeighbors", () => {
  it("EZE y AEP son vecinos mutuos", () => {
    const n = defaultNeighbors();
    expect(n.EZE).toContain("AEP");
    expect(n.AEP).toContain("EZE");
  });
});

describe("runResearchDirector — ejecución y pool", () => {
  it("acumula en un pool común y el mejor sale del engine", async () => {
    const runMove = vi.fn(async (m: DirectorMove): Promise<PooledItinerary[]> => {
      if (m.destination === "MAD") return [confirmed(`mad-${m.lever}`, "MAD", m.lever === "baseline" ? 800 : 750)];
      return [confirmed(`bcn-${m.lever}`, "BCN", 900)];
    });
    const r = await runResearchDirector(monthIntent, profile, freshBudget(), { runMove }, { maxDestinations: 2, plateauPatience: 5 });
    // El campeón de MAD es el más barato aportado por alguna palanca (750).
    const mad = r.pool.champions.find((c) => c.destination === "MAD");
    expect(mad?.scored.candidate.priceUsd).toBe(750);
    expect(r.pool.byDestination.map((d) => d.destination).sort()).toEqual(["BCN", "MAD"]);
  });

  it("emite un ResearchStep por movida (onStep)", async () => {
    const steps: string[] = [];
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => [confirmed(`${m.destination}-${m.lever}`, m.destination, 800)];
    const r = await runResearchDirector(monthIntent, profile, freshBudget(), {
      runMove,
      onStep: (s) => steps.push(`${s.lever}:${s.destination}`),
    }, { maxDestinations: 1, plateauPatience: 99 });
    expect(steps.length).toBe(r.steps.length);
    expect(steps[0]).toBe("baseline:MAD");
  });

  it("SOLO confirmados entran (los estimados que devuelva el executor se descartan)", async () => {
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      const c = confirmed(`${m.destination}-x`, m.destination, 800);
      const est: PooledItinerary = { ...c, candidate: { ...c.candidate, id: `${m.destination}-est`, priceUsd: 400, confidence: "estimated" }, signature: `${m.destination}-est` };
      return [c, est];
    };
    const r = await runResearchDirector(monthIntent, profile, freshBudget(), { runMove }, { maxDestinations: 1, plateauPatience: 99 });
    // El estimado de 400 NO puede ser el campeón; gana el confirmado de 800.
    const mad = r.pool.champions.find((c) => c.destination === "MAD");
    expect(mad?.scored.candidate.priceUsd).toBe(800);
    expect(r.pool.droppedNotConfirmed).toBeGreaterThan(0);
  });
});

describe("runResearchDirector — cerebro híbrido (rankMoves)", () => {
  it("aplica el orden/poda de rankMoves y emite onPlan", async () => {
    const seen: string[] = [];
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      seen.push(`${m.lever}:${m.destination}`);
      return [confirmed(`${m.destination}-${m.lever}`, m.destination, 800)];
    };
    let planned: { count: number; source: string } | null = null;
    const r = await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      {
        runMove,
        onPlan: (p) => (planned = { count: p.count, source: p.source }),
      },
      {
        maxDestinations: 2,
        plateauPatience: 99,
        // "IA": corré solo baseline BCN (índice 1), podá el resto.
        rankMoves: async (moves) => ({ moves: [moves[1]], rationale: "solo BCN", source: "ai" }),
      },
    );
    expect(seen).toEqual(["baseline:BCN"]); // corrió solo la movida elegida
    expect(planned).not.toBeNull();
    expect(planned!.count).toBe(1);
    expect(r.plan?.source).toBe("ai");
  });

  it("si rankMoves tira, usa el orden original (fallback)", async () => {
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => [confirmed(`${m.destination}`, m.destination, 800)];
    const r = await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 2, plateauPatience: 99, rankMoves: async () => { throw new Error("LLM caído"); } },
    );
    expect(r.plan?.source).toBe("fallback");
    // Igual corrió (con el ladder original): hay campeones.
    expect(r.pool.champions.length).toBeGreaterThan(0);
  });
});

describe("runResearchDirector — orquestación adaptativa (chooseNext, Fase 3)", () => {
  it("corre baseline primero y luego las palancas que elige la IA", async () => {
    const seen: string[] = [];
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      seen.push(m.lever);
      return [confirmed(`${m.destination}-${m.lever}`, m.destination, 800)];
    };
    // La IA elige widen-dates y después stop.
    let calls = 0;
    const chooseNext = async () => {
      calls++;
      return calls === 1
        ? { lever: "widen-dates" as const, rationale: "amplío fechas", source: "ai" }
        : { lever: "stop" as const, rationale: "suficiente", source: "ai" };
    };
    const r = await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 1, plateauPatience: 99, chooseNext },
    );
    expect(seen.filter((l) => l === "baseline").length).toBe(1); // baseline sembró
    expect(seen).toContain("widen-dates");
    expect(r.plan?.source).toBe("ai");
    expect(r.metric.directed).toBe(true);
    // La palanca elegida por la IA lleva su rationale en el step.
    expect(r.steps.some((s) => s.rationale === "amplío fechas")).toBe(true);
  });

  it("baranda: si la IA elige algo inválido, sigue con el orden determinista", async () => {
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => [confirmed(`${m.destination}-${m.lever}`, m.destination, 800)];
    // Elige una palanca inexistente → el director cae a la primera disponible.
    const chooseNext = async (_ctx: { availableLevers: string[] }) => ({ lever: "no-existe" as never, source: "ai" });
    const r = await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 1, plateauPatience: 99, chooseNext },
    );
    // Corrió más que solo baseline (no se colgó por la elección inválida).
    expect(r.steps.filter((s) => s.status === "ran").length).toBeGreaterThan(1);
  });

  it("la métrica compara movesToBest dirigido vs. determinista (mismo set)", async () => {
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      // widen-dates es la que trae el más barato para MAD.
      const price = m.lever === "widen-dates" ? 700 : 900;
      return [confirmed(`${m.destination}-${m.lever}`, m.destination, price)];
    };
    const chooseNext = async () => ({ lever: "widen-dates" as const, source: "ai" });
    const r = await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 1, plateauPatience: 99, chooseNext },
    );
    expect(r.metric.bestUsdTotal).toBe(700);
    expect(r.metric.directedMovesToBest).toBeGreaterThan(0);
    expect(r.metric.deterministicMovesToBest).toBeGreaterThan(0);
  });
});

describe("runResearchDirector — parada", () => {
  it("meseta: corta tras K movidas sin mejorar", async () => {
    // Cada movida devuelve lo mismo (no mejora) → tras patience movidas sin mejora corta.
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => [confirmed(`${m.destination}-fixed`, m.destination, 800)];
    const r = await runResearchDirector(monthIntent, profile, freshBudget(), { runMove }, { maxDestinations: 1, plateauPatience: 2 });
    expect(r.stoppedBy).toBe("plateau");
    // baseline (mejora, nuevo dest) + 2 sin mejorar = 3 pasos corridos.
    expect(r.steps.filter((s) => s.status === "ran").length).toBe(3);
  });

  it("presupuesto: sin llamadas disponibles saltea; tiempo agotado corta", async () => {
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => [confirmed(`${m.destination}`, m.destination, 800)];
    // Solo alcanza para 1 movida (8 llamadas).
    const r = await runResearchDirector(monthIntent, profile, freshBudget({ ignav: 8 }), { runMove }, { maxDestinations: 2, plateauPatience: 99 });
    const ran = r.steps.filter((s) => s.status === "ran").length;
    const skipped = r.steps.filter((s) => s.status === "skipped").length;
    expect(ran).toBe(1);
    expect(skipped).toBeGreaterThan(0);
  });

  it("tiempo agotado corta con stoppedBy=budget", async () => {
    let t = 0;
    const clock = () => t;
    const budget = new ResearchBudget({ maxCallsByProvider: { ignav: 999 }, maxWallClockMs: 5_000, maxDestinations: 3 }, clock);
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      t += 3_000; // cada movida "tarda" 3s
      return [confirmed(`${m.destination}-${m.lever}`, m.destination, 800 - t / 100)];
    };
    const r = await runResearchDirector(monthIntent, profile, budget, { runMove }, { maxDestinations: 2, plateauPatience: 99 });
    expect(r.stoppedBy).toBe("budget");
  });
});

describe("runResearchDirector — composición y backtracking acotado (2.9, 2.10, R14)", () => {
  it("composición: una palanca ganadora compone sus parámetros en activeIntent para las siguientes", async () => {
    const executedMoves: DirectorMove[] = [];
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      executedMoves.push(m);
      // widen-dates mejora notablemente (de 800 a 700)
      if (m.lever === "widen-dates") return [confirmed("mad-widen", "MAD", 700)];
      return [confirmed(`mad-${m.lever}`, "MAD", 800)];
    };

    let step = 0;
    const chooseNext = async () => {
      step++;
      if (step === 1) return { lever: "widen-dates" as const, source: "ai" };
      if (step === 2) return { lever: "alt-airports" as const, source: "ai" };
      return { lever: "stop" as const, source: "ai" };
    };

    await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 1, plateauPatience: 99, chooseNext },
    );

    const widenMove = executedMoves.find((m) => m.lever === "widen-dates");
    const altMove = executedMoves.find((m) => m.lever === "alt-airports");

    expect(widenMove).toBeDefined();
    expect(altMove).toBeDefined();
    // La movida alt-airports se ejecutó con la ventana de fechas ampliada que ganó en widen-dates
    expect(altMove?.intent.dateWindow?.windowDays).toBe(widenMove?.intent.dateWindow?.windowDays);
    expect(altMove?.intent.dateWindow?.windowDays).toBeGreaterThan(monthIntent.dateWindow!.windowDays);
  });

  it("backtracking acotado: una palanca que mejora notablemente sigue disponible para re-entrada hasta maxReentries", async () => {
    const executedLevers: string[] = [];
    let price = 1000;
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      executedLevers.push(m.lever);
      // Cada corrida de widen-dates mejora un 15% (mejora 'large')
      if (m.lever === "widen-dates") price -= 150;
      return [confirmed(`mad-${m.lever}-${price}`, "MAD", price)];
    };

    let calls = 0;
    const availableSnapshots: string[][] = [];
    const chooseNext = async (ctx: { availableLevers: string[] }) => {
      calls++;
      availableSnapshots.push([...ctx.availableLevers]);
      if (calls <= 2) {
        return { lever: "widen-dates" as const, source: "ai" };
      }
      return { lever: "stop" as const, source: "ai" };
    };

    await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 1, plateauPatience: 99, chooseNext, maxReentries: 1 },
    );

    // Baseline (1) + widen-dates (1) + widen-dates reentrada (1) = 2 widen-dates ejecutados
    const widenCount = executedLevers.filter((l) => l === "widen-dates").length;
    expect(widenCount).toBe(2);

    // En la 3ra llamada a chooseNext, widen-dates ya agotó su reentrada (maxReentries = 1) y no aparece
    expect(availableSnapshots[2]).not.toContain("widen-dates");
  });

  it("backtracking acotado: una palanca sin mejora se agota de inmediato", async () => {
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => [confirmed(`mad-${m.lever}`, "MAD", 800)];

    let availableAfterAlt: string[] = [];
    let step = 0;
    const chooseNext = async (ctx: { availableLevers: string[] }) => {
      step++;
      if (step === 1) return { lever: "alt-airports" as const, source: "ai" };
      availableAfterAlt = [...ctx.availableLevers];
      return { lever: "stop" as const, source: "ai" };
    };

    await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      { maxDestinations: 1, plateauPatience: 99, chooseNext, maxReentries: 2 },
    );

    // Como alt-airports no mejoró (devolvió 800 igual que baseline), se agotó de inmediato
    expect(availableAfterAlt).not.toContain("alt-airports");
  });

  it("hard cap R14: maxReentries no puede superar 2 aunque se configure un número mayor", async () => {
    let price = 1000;
    const runMove = async (m: DirectorMove): Promise<PooledItinerary[]> => {
      if (m.lever === "widen-dates") price -= 150;
      return [confirmed(`mad-${m.lever}-${price}`, "MAD", price)];
    };

    let widenCalls = 0;
    const chooseNext = async (ctx: { availableLevers: string[] }) => {
      if (ctx.availableLevers.includes("widen-dates")) {
        widenCalls++;
        return { lever: "widen-dates" as const, source: "ai" };
      }
      return { lever: "stop" as const, source: "ai" };
    };

    await runResearchDirector(
      monthIntent,
      profile,
      freshBudget(),
      { runMove },
      // Intento pasar maxReentries: 10, pero debe topar en 2 reentradas (1 inicial + 2 reentradas = 3 ejecuciones max)
      { maxDestinations: 1, plateauPatience: 99, chooseNext, maxReentries: 10 },
    );

    expect(widenCalls).toBe(3); // 1 inicial + 2 reentradas = 3
  });
});
