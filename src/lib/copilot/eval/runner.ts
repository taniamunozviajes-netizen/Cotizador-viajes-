/**
 * Runner OFFLINE del banco (capa "router"): ejecuta un caso contra la lógica real del
 * copiloto, sin red ni gasto, y devuelve el ESTADO resultante para compararlo.
 *
 *   routeInput → (refine | interpret con LLM mockeado) → planSearch → búsqueda con un
 *   Ignav falso sobre las fechas del plan → ranking.
 *
 * `checkCase` lista las diferencias contra lo esperado (vacío = pasa). El runner del
 * agente (Fase 3) va a producir la misma `Observation`, así el banco no cambia.
 */

import { routeInput, type CopilotRoute } from "../thread";
import { refineTurn } from "../refineTurn";
import { planSearch, type SearchPlan } from "@/lib/quote/planSearch";
import type { QuoteIntent } from "@/lib/quote/session";
import { parseIntent } from "@/lib/ai/parseIntent";
import { runMultiSearch } from "@/lib/flights/multiSearch";
import { candidatesFromFlights } from "@/lib/scoring/adapt";
import { score } from "@/lib/scoring/engine";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import type { FlightResult } from "@/lib/flights/types";
import { fakeSearcher } from "./fixtures";
import type { EvalCase, PlanExpectation } from "./types";

export interface Observation {
  route: CopilotRoute;
  /** Intención aplicada a la sesión al terminar el turno. */
  applied: QuoteIntent;
  /** Intención propuesta como diff a confirmar (null si no hay). */
  pending: QuoteIntent | null;
  changes: string[];
  /** null = la lógica actual no lo informa. */
  needsSearch: boolean | null;
  plan: SearchPlan | null;
  /** Dataset buscado con el Ignav falso (solo si el plan es ejecutable). */
  dataset: FlightResult[];
  /** Rankings nombrados presentes, con la fecha de salida de cada uno. */
  rankings: Record<string, { id: string; date: string; provider: string } | null>;
}

const MARKET = { market: "US" };

/** Fechas de salida que recorre un plan. */
export function planDates(plan: SearchPlan): string[] {
  const dates = plan.flight.departureDates;
  return dates?.length ? dates : plan.flight.departureDate ? [plan.flight.departureDate] : [];
}

/** Ejecuta un caso "router". */
export async function runCase(c: EvalCase): Promise<Observation> {
  const intent0 = c.state.intent;
  const route = routeInput(c.input, {
    intent: intent0,
    hasGrid: Boolean(c.state.hasGrid),
    hasFlights: Boolean(c.state.hasFlights),
    hasResearch: Boolean(c.state.hasResearch),
    today: c.today,
  });

  let applied: QuoteIntent = intent0;
  let pending: QuoteIntent | null = null;
  let changes: string[] = [];
  let needsSearch: boolean | null = null;

  if (route === "refine") {
    // La misma decisión que toma la UI: aplicar, pedir confirmación (diff) o repreguntar.
    const turn = refineTurn(intent0, c.input, { today: c.today });
    if (turn.kind === "applied") {
      applied = { ...intent0, ...turn.patch };
      changes = turn.changes;
      needsSearch = turn.needsSearch;
    } else if (turn.kind === "confirm") {
      pending = { ...intent0, ...turn.patch };
      changes = turn.changes;
      needsSearch = turn.needsSearch;
    } else if (turn.kind === "clarify") {
      pending = turn.partial ? { ...intent0, ...turn.partial.patch } : null;
      needsSearch = false;
    }
  } else if (route === "interpret") {
    const json = JSON.stringify(c.llmIntent ?? {});
    const r = await parseIntent(c.input, async () => json, { today: c.today });
    applied = r.intent;
  }

  const planIntent = pending ?? applied;
  const plan = planIntent.route?.destinations?.length ? planSearch(planIntent, MARKET) : null;

  let dataset: FlightResult[] = [];
  const rankings: Observation["rankings"] = {};
  if (plan?.executable && plan.shape !== "month") {
    const f = plan.flight;
    const dates = planDates(plan);
    const res = await runMultiSearch(fakeSearcher(), {
      origins: f.origins,
      destinations: f.destinations,
      departureDate: f.departureDate,
      ...(dates.length > 1 ? { departureDates: dates } : {}),
      flexOutDays: 0,
      flexReturnDays: 0,
      adults: f.adults,
      children: f.children,
      infantsInSeat: f.infantsInSeat,
      infantsOnLap: f.infantsOnLap,
      cabinClass: f.cabinClass,
      maxStops: f.maxStops,
      market: f.market,
      currency: "USD",
    });
    dataset = res.results;
    const ranking = score(candidatesFromFlights(dataset), {
      weights: { ...DEFAULT_WEIGHTS },
      constraints: planIntent.preferences?.constraints,
    }) as unknown as Record<string, { candidate: { id: string } } | null>;
    const byId = new Map(dataset.map((r) => [r.id, r]));
    for (const [name, v] of Object.entries(ranking)) {
      if (!v || typeof v !== "object" || !("candidate" in v)) continue;
      const r = byId.get(v.candidate.id);
      rankings[name] = r ? { id: r.id, date: r.outbound.segments[0]?.departsAt.slice(0, 10) ?? "", provider: r.provider } : null;
    }
  }

  return { route, applied, pending, changes, needsSearch, plan, dataset, rankings };
}

/** ¿`actual` contiene a `expected`? (objetos: subconjunto; null esperado ≈ ausente). */
export function matchesSubset(actual: unknown, expected: unknown): boolean {
  if (expected === null) return actual === null || actual === undefined;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matchesSubset(actual[i], e));
  }
  if (typeof expected === "object" && expected) {
    if (typeof actual !== "object" || actual === null) return false;
    return Object.entries(expected).every(([k, v]) => matchesSubset((actual as Record<string, unknown>)[k], v));
  }
  return actual === expected;
}

const j = (v: unknown) => JSON.stringify(v);

function checkPlan(plan: SearchPlan | null, e: PlanExpectation, out: string[]): void {
  if (!plan) {
    out.push("plan: no hay plan");
    return;
  }
  const f = plan.flight;
  const dates = planDates(plan);
  const pairs: [string, unknown, unknown][] = [
    ["shape", plan.shape, e.shape],
    ["datesCount", dates.length, e.datesCount],
    ["firstDate", dates[0], e.firstDate],
    ["lastDate", dates[dates.length - 1], e.lastDate],
    ["departureDate", f.departureDate, e.departureDate],
    ["windowDays", f.windowDays, e.windowDays],
    ["nightsMin", f.nightsMin, e.nightsMin],
    ["nightsMax", f.nightsMax, e.nightsMax],
    ["origins", f.origins, e.origins],
    ["destinations", f.destinations, e.destinations],
    ["ignavCalls", plan.estimatedCost.ignavCalls, e.ignavCalls],
  ];
  for (const [k, actual, expected] of pairs) {
    if (expected !== undefined && !matchesSubset(actual, expected)) out.push(`plan.${k}: ${j(actual)} ≠ ${j(expected)}`);
  }
  if (e.noteIncludes && !plan.estimatedCost.note.includes(e.noteIncludes)) {
    out.push(`plan.note no menciona "${e.noteIncludes}": ${plan.estimatedCost.note}`);
  }
}

/** Diferencias entre lo observado y lo esperado. Vacío = el caso pasa. */
export function checkCase(c: EvalCase, o: Observation): string[] {
  const e = c.expect;
  const out: string[] = [];
  if (e.route !== undefined) {
    const ok = Array.isArray(e.route) ? e.route.includes(o.route) : e.route === o.route;
    if (!ok) out.push(`route: ${o.route} ≠ ${j(e.route)}`);
  }
  if (e.applied && !matchesSubset(o.applied, e.applied)) out.push(`applied: ${j(o.applied)} no contiene ${j(e.applied)}`);
  for (const k of e.appliedUnchanged ?? []) {
    if (j(o.applied[k]) !== j(c.state.intent[k])) out.push(`applied.${k} cambió sin confirmar: ${j(c.state.intent[k])} → ${j(o.applied[k])}`);
  }
  if (e.pending === null && o.pending) out.push(`pending: no debía haber propuesta y hay ${j(o.pending)}`);
  if (e.pending) {
    if (!o.pending) out.push(`pending: falta la propuesta (diff a confirmar) ${j(e.pending)}`);
    else if (!matchesSubset(o.pending, e.pending)) out.push(`pending: ${j(o.pending)} no contiene ${j(e.pending)}`);
  }
  for (const k of e.pendingUnchanged ?? []) {
    if (o.pending && j(o.pending[k]) !== j(c.state.intent[k])) out.push(`pending.${k} perdió el criterio: ${j(c.state.intent[k])} → ${j(o.pending[k])}`);
  }
  if (e.needsSearch !== undefined && o.needsSearch !== e.needsSearch) out.push(`needsSearch: ${o.needsSearch} ≠ ${e.needsSearch}`);
  if (e.plan) checkPlan(o.plan, e.plan, out);
  if (e.datesConsidered !== undefined) {
    const n = new Set(o.dataset.map((r) => r.outbound.segments[0]?.departsAt.slice(0, 10))).size;
    if (n !== e.datesConsidered) out.push(`datesConsidered: ${n} ≠ ${e.datesConsidered}`);
  }
  for (const name of e.rankings ?? []) {
    const r = o.rankings[name];
    if (!r || !r.id || !r.date || !r.provider) out.push(`ranking "${name}" ausente o sin id/fecha/fuente`);
  }
  return out;
}
