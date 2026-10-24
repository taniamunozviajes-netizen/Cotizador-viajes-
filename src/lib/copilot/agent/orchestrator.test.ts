import { describe, expect, it } from "vitest";
import type { QuoteIntent } from "@/lib/quote/session";
import { EMPTY_SEARCH_STATE } from "../state";
import { TOOLS } from "../tools/registry";
import { fakeApi, scriptedModel, stateWith, type ScriptStep } from "../eval/agent";
import { makeFlight } from "../fixtures";
import { zodToJsonSchema } from "./jsonSchema";
import type { ChatModel } from "./model";
import { AgentAbortedError, agentToolSpecs, runAgentTurn, type AgentEvent, type AgentTurnInput } from "./orchestrator";
import { AllowedNumbers, checkNumbers } from "./guard";
import { SYSTEM_PROMPT, serializeState, summarizeHistory } from "./prompt";

const TODAY = "2026-10-20";
interface Schema {
  required?: string[];
  properties: Record<string, Schema>;
  items: Schema;
  pattern?: string;
  anyOf: Schema[];
}
const TRIP: QuoteIntent = {
  route: { origins: ["EZE"], destinations: ["MAD"] },
  dateWindow: { start: "2027-03-12", windowDays: 1 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};
const SEARCH = { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", adults: 2 };

function input(over: Partial<AgentTurnInput> = {}): AgentTurnInput {
  return { message: "Buscá EZE a MAD el 12/03/2027", trip: TRIP, state: EMPTY_SEARCH_STATE, budgetUsd: 0.5, today: TODAY, ...over };
}

function run(steps: ScriptStep[], over: Partial<AgentTurnInput> = {}, deps: { api?: ReturnType<typeof fakeApi>; maxIterations?: number; timeoutMs?: number; model?: ChatModel } = {}) {
  const api = deps.api ?? fakeApi({});
  const events: AgentEvent[] = [];
  let n = 0;
  const p = runAgentTurn(input(over), {
    model: deps.model ?? scriptedModel(steps),
    api: api.api,
    emit: (e) => events.push(e),
    newId: (x) => `${x}${++n}`,
    now: () => new Date("2026-10-20T15:00:00Z"),
    maxIterations: deps.maxIterations,
    timeoutMs: deps.timeoutMs,
  });
  return { p, events, calls: api.calls };
}

describe("tools expuestas al modelo", () => {
  it("cada tool del registry tiene un JSON Schema de objeto, estricto", () => {
    for (const t of TOOLS) {
      const s = zodToJsonSchema(t.input);
      expect(s.type, t.name).toBe("object");
      expect(s.additionalProperties, t.name).toBe(false);
    }
  });

  it("traduce opcionales, enums, regex y uniones", () => {
    const search = agentToolSpecs().find((t) => t.name === "search_flights")!.parameters as unknown as Schema;
    expect(search.required).toEqual(["origins", "destinations"]);
    expect(search.properties.origins.items.pattern).toBe("^[A-Za-z]{3}$");
    expect(search.properties.maxStops.anyOf).toContainEqual({ type: "null" });
    const upd = agentToolSpecs().find((t) => t.name === "update_search")!.parameters as unknown as Schema;
    expect(upd.properties.addRequirements.items.properties.criterion.anyOf.length).toBeGreaterThan(5);
    expect(agentToolSpecs().map((t) => t.name)).toEqual(expect.arrayContaining(["ask_user", "set_markup", "query_flights"]));
  });

  it("el prompt y el estado no llevan el dataset crudo", () => {
    const flights = Array.from({ length: 300 }, (_, i) => makeFlight({ date: "2027-03-12", origin: "EZE", destination: "MAD", priceUsd: 900 + i, flightNumber: `9${i}` }));
    const s = serializeState(TRIP, stateWith([{ id: "s1", results: flights }]), { capUsd: 0.5 });
    expect(s.length).toBeLessThan(2000);
    expect(JSON.parse(s).searches[0]).toMatchObject({ id: "s1", itineraries: 300, pax: 2, minTotalUsd: { bookable: 900 }, minPerPersonUsd: { bookable: 450 } });
    expect(SYSTEM_PROMPT).toMatch(/query_flights/);
    expect(summarizeHistory(Array.from({ length: 10 }, (_, i) => ({ role: "user" as const, text: `m${i}` })))).toMatch(/^\(4 mensajes anteriores omitidos\)/);
  });
});

describe("loop de tool calling", () => {
  it("busca, el texto cita datos de la tool y emite plan → tool_start → tool_end → text", async () => {
    const { p, events } = run([
      { tools: [{ name: "search_flights", args: SEARCH }] },
      (ctx) => {
        const top = (ctx.results[0].output as { top: { id: string; priceUsd: number }[] }).top[0];
        return { text: `La más barata es ${top.id} a US$ ${top.priceUsd}.` };
      },
    ]);
    const r = await p;
    expect(r.source).toBe("ai");
    expect(r.accounting.guard).toBe("ok");
    // ITA y Google (la base) son gratis.
    expect(r.spent.providerUsd).toBe(0);
    const types = events.map((e) => e.type);
    // Los resultados van al workspace en vivo: lo parcial (ITA o Google, el que vuelva
    // primero) antes de que termine la tool y todo al terminar; después las tarjetas.
    expect(types.slice(0, 2)).toEqual(["plan", "tool_start"]);
    expect(types.indexOf("results")).toBeLessThan(types.indexOf("tool_end"));
    expect(types.indexOf("tool_end")).toBeLessThan(types.lastIndexOf("results"));
    expect(types.lastIndexOf("results")).toBeLessThan(types.indexOf("options"));
    const shown = [...events].reverse().find((e) => e.type === "results");
    expect(shown).toMatchObject({ type: "results", tool: "search_flights", display: { kind: "flights", tool: "search_flights" } });
    if (shown?.type === "results" && shown.display.kind === "flights") {
      expect(shown.display.results.length).toBe(shown.display.total);
      expect(shown.display.searchId).toBe(r.state.searches.at(-1)?.id);
    }
    expect(types.slice(types.indexOf("text"))).toEqual(types.filter((t) => t === "text"));
    expect(r.rankings[0]?.rows[0]?.source).toBeDefined();
    // Lo que mostró queda como decisión (resuelve "la segunda opción anterior").
    expect(r.state.decisions.at(-1)?.itineraryIds?.length).toBe(1);
  });

  it("un error de la tool vuelve al modelo y el loop sigue", async () => {
    const api = fakeApi({ flights: "error" });
    const r = await run([{ tools: [{ name: "search_flights", args: { ...SEARCH, sources: ["ignav"] } }] }, { text: "No pude buscar: falló el proveedor." }], {}, { api }).p;
    expect(r.toolCalls[0]).toMatchObject({ name: "search_flights", ok: false });
    expect(r.text).toMatch(/No pude buscar/);
    // La búsqueda fallida igual cuenta su costo estimado (nunca se subestima el gasto).
    expect(r.spent.providerUsd).toBeGreaterThan(0);
  });

  it("cuenta los errores de tool calling (tool inexistente, JSON roto)", async () => {
    const model: ChatModel = scriptedModel([{ text: "No tengo cómo reservar." }]);
    const broken: ChatModel = async (req) => {
      if (req.messages.some((m) => m.role === "tool")) return model(req);
      return { content: null, toolCalls: [{ id: "x", name: "query_flights", arguments: "{no json" }, { id: "y", name: "reservar_vuelo", arguments: "{}" }], usage: { model: "m", promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, latencyMs: 0 } };
    };
    const r = await run([], {}, { model: broken }).p;
    expect(r.toolCallErrors).toBe(2);
    expect(r.text).toMatch(/reservar/);
  });

  it("corta en el máximo de iteraciones con un fallback determinista", async () => {
    const loop: ScriptStep = { tools: [{ name: "get_state", args: {} }] };
    const r = await run([loop, loop, loop, loop], {}, { maxIterations: 3 }).p;
    expect(r.llmCalls).toBe(3);
    expect(r.stoppedBy).toBe("answer"); // el último paso se fuerza a texto (tool_choice none)
    expect(r.source).toBe("fallback");
  });

  it("timeout total: corta el turno y responde con lo que alcanzó", async () => {
    const slow: ChatModel = (req) =>
      new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const r = await run([], {}, { model: slow, timeoutMs: 20 }).p;
    expect(r.stoppedBy).toBe("timeout");
    expect(r.source).toBe("fallback");
  });

  it("Detener: lanza AgentAbortedError y no vuelve a llamar al modelo", async () => {
    const ctrl = new AbortController();
    let calls = 0;
    const model: ChatModel = async (req) => {
      calls++;
      ctrl.abort();
      return scriptedModel([{ tools: [{ name: "get_state", args: {} }] }])(req);
    };
    await expect(runAgentTurn(input(), { model, api: fakeApi({}).api, signal: ctrl.signal })).rejects.toBeInstanceOf(AgentAbortedError);
    expect(calls).toBe(1);
  });
});

describe("política de gasto (T3.3)", () => {
  it("un lote que supera el tope no corre: queda como plan confirmable", async () => {
    const { p, calls, events } = run([{ tools: [{ name: "search_flights", args: { ...SEARCH, sources: ["ignav"], departureDates: Array.from({ length: 20 }, (_, i) => `2027-03-${String(i + 1).padStart(2, "0")}`) } }] }], { budgetUsd: 0.01 });
    const r = await p;
    expect(calls).toHaveLength(0);
    expect(r.stoppedBy).toBe("budget");
    expect(r.blockedPlan?.estimateUsd).toBeCloseTo(0.04);
    expect(r.pending[0].action).toMatchObject({ kind: "agent_plan", capUsd: 0.01, calls: [{ tool: "search_flights" }] });
    expect(events.find((e) => e.type === "plan")).toMatchObject({ needsConfirmation: true });
    expect(r.text).toMatch(/tope por pedido es US\$ 0,01/);
  });

  it("tope 0 = preguntar antes de cualquier búsqueda paga; lo gratis corre igual", async () => {
    const r = await run([{ tools: [{ name: "search_flights", args: { ...SEARCH, sources: ["ignav"] } }] }], { budgetUsd: 0 }).p;
    expect(r.stoppedBy).toBe("budget");
    expect(r.text).toMatch(/preguntar siempre/);
    // ITA + Google no se pagan: corren aunque el tope sea 0.
    const ref = await run([{ tools: [{ name: "search_flights", args: SEARCH }] }, { text: "Busqué en ITA y Google." }], { budgetUsd: 0 }).p;
    expect(ref.stoppedBy).toBe("answer");
    expect(ref.toolCalls[0]).toMatchObject({ name: "search_flights", ok: true });
    const free = await run([{ tools: [{ name: "get_state", args: {} }] }, { text: "Nada buscado todavía." }], { budgetUsd: 0 }).p;
    expect(free.stoppedBy).toBe("answer");
  });

  it("un plan aprobado se ejecuta antes de volver al modelo, dentro del tope ampliado", async () => {
    const plan = [{ tool: "search_flights", args: SEARCH as Record<string, unknown>, estimateUsd: 0.003 }];
    const { p, calls } = run([{ text: "Listo, ya está buscado." }], { budgetUsd: 0, approvedPlan: plan });
    const r = await p;
    // ITA y Google, una llamada cada uno.
    expect(calls.map((c) => [c.path, c.body.providers])).toEqual([
      ["/api/flights", ["itamx"]],
      ["/api/flights", ["gflights"]],
    ]);
    expect(r.toolCalls[0]).toMatchObject({ name: "search_flights", ok: true });
    expect(r.stoppedBy).toBe("answer");
  });

  it("las tools quote-mutation vuelven siempre como cambio pendiente", async () => {
    const r = await run(
      [{ tools: [{ name: "update_search", args: { departureStart: "2027-04-01", windowDays: 30 } }, { name: "set_markup", args: { percent: 0 } }] }, { text: "Te dejé dos cambios para confirmar." }],
      { markupPercent: 25 },
    ).p;
    expect(r.pending.map((p) => p.action.kind)).toEqual(["apply_intent", "set_markup"]);
    expect(r.pending[1].action).toMatchObject({ percent: 0, diff: ["Markup: 25% → 0%"] });
  });

  it("ask_user corta el turno con la pregunta y sus opciones", async () => {
    const r = await run([{ tools: [{ name: "ask_user", args: { question: "¿Qué mes?", options: ["Abril", "Mayo"] } }] }]).p;
    expect(r.stoppedBy).toBe("ask");
    expect(r.ask).toEqual({ question: "¿Qué mes?", options: ["Abril", "Mayo"] });
    expect(r.llmCalls).toBe(1);
  });
});

describe("guarda numérica (T3.5)", () => {
  it("permite números de las tools, sus diferencias y horas/minutos; rechaza los inventados", () => {
    const a = new AllowedNumbers();
    a.addValue({ top: [{ priceUsd: 1234.5, durationMinutes: 400 }, { priceUsd: 1314 }], date: "2027-03-12" });
    const allowed = a.seal();
    expect(checkNumbers("Sale el 12/03 a US$ 1.234,50; tarda 6 h 40 min; la otra US$ 80 más.", allowed).ok).toBe(true);
    expect(checkNumbers("Hay una a US$ 999.", allowed)).toEqual({ ok: false, unsupported: [999] });
    expect(checkNumbers("Otra a USD 1.500 y otra a $ 77.", allowed)).toEqual({ ok: false, unsupported: [1500, 77] });
    // Solo se vigilan los montos: fechas y conteos derivados no son precios.
    expect(checkNumbers("Ventana del 10/05/27 al 16/05, 27 opciones.", allowed).ok).toBe(true);
    // El por persona no se calcula en la guarda: tiene que venir explícito de una tool.
    expect(checkNumbers("US$ 657 por persona.", a.seal()).ok).toBe(false);
    a.addValue({ totalUsd: 1314, perPersonUsd: 657, pax: 2 });
    expect(checkNumbers("US$ 1.314 en total, US$ 657 por persona.", a.seal()).ok).toBe(true);
  });

  it("lo mostrado vale citado en la oración anterior del mismo párrafo, no en otro párrafo ni con otro id", () => {
    const item = (id: string, totalUsd: number) => ({ id, label: "", totalUsd, perPersonUsd: totalUsd / 2, pax: 2, source: "bookable" as const, searchId: "s1", at: "" });
    const shown = [item("ignav-a", 2279), item("ignav-b", 1999)];
    const allowed = new AllowedNumbers().seal();
    expect(checkNumbers("La segunda fue ignav-a: EZE → MAD, 1 escala. Es reservable por US$ 2.279 en total (US$ 1.139,50 por persona).", allowed, shown).ok).toBe(true);
    expect(checkNumbers("La segunda fue ignav-a.\nEs reservable por US$ 2.279.", allowed, shown)).toEqual({ ok: false, unsupported: [2279] });
    expect(checkNumbers("Volvemos a ignav-b. Sale US$ 2.279.", allowed, shown)).toEqual({ ok: false, unsupported: [2279] });
    // La diferencia entre dos mostrados citados (mismo tipo) vale; mezclar total con por persona no.
    expect(checkNumbers("ignav-a es US$ 280 más cara que ignav-b.", allowed, shown).ok).toBe(true);
    expect(checkNumbers("ignav-a es US$ 140 más cara por persona que ignav-b.", allowed, shown).ok).toBe(true);
    expect(checkNumbers("ignav-a es US$ 1.280 más cara que ignav-b.", allowed, shown)).toEqual({ ok: false, unsupported: [1280] });
    expect(checkNumbers("ignav-a sale US$ 280 más.", allowed, shown)).toEqual({ ok: false, unsupported: [280] });
    expect(checkNumbers("Volvemos a ignav-a, a US$ 2.279. Es US$ 280 más que ignav-b (US$ 1.999).", allowed, shown).ok).toBe(true);
    // El precio de otro mostrado no vale aunque esté en la oración anterior: la oración cita a ignav-b.
    expect(checkNumbers("Volvemos a ignav-a. ignav-b sale US$ 2.279.", allowed, shown)).toEqual({ ok: false, unsupported: [2279] });
  });

  it("las diferencias solo se permiten entre montos del mismo tipo (total con total)", () => {
    const a = new AllowedNumbers();
    a.addValue({ top: [{ totalUsd: 2000, perPersonUsd: 1000 }, { totalUsd: 2400, perPersonUsd: 1200 }] });
    const allowed = a.seal();
    expect(checkNumbers("La otra sale US$ 400 más en total (US$ 200 más por persona).", allowed).ok).toBe(true);
    // 2400 − 1000 mezcla total con por persona: no es un dato.
    expect(checkNumbers("Diferencia de US$ 1.400.", allowed).ok).toBe(false);
  });

  it("si el texto inventa un precio, reintenta una vez y después cae al fallback determinista", async () => {
    const retryOk = await run([{ tools: [{ name: "search_flights", args: SEARCH }] }, { text: "Está a US$ 77777." }, { text: "Encontré opciones reservables." }]).p;
    expect(retryOk.accounting.guard).toBe("retry");
    expect(retryOk.text).toBe("Encontré opciones reservables.");

    const fb = await run([{ tools: [{ name: "search_flights", args: SEARCH }] }, { text: "Está a US$ 77777." }, { text: "Ahora a US$ 66666." }]).p;
    expect(fb.accounting.guard).toBe("fallback");
    expect(fb.source).toBe("fallback");
    expect(fb.text).not.toMatch(/77777|66666/);
    expect(fb.text).toMatch(/Busqué vuelos/);
  });
});

describe("Fase 4: lo que el hilo muestra además del texto", () => {
  const near = () =>
    stateWith([
      {
        id: "s1",
        results: [
          makeFlight({ date: "2027-03-12", origin: "EZE", destination: "MAD", priceUsd: 1000, flightNumber: "1" }),
          makeFlight({ date: "2027-03-13", origin: "EZE", destination: "MAD", priceUsd: 900, flightNumber: "2" }),
        ],
      },
    ]);
  const queryCheapestOn12 = (): ScriptStep[] => [
    { tools: [{ name: "query_flights", args: { filter: { dateFrom: "2027-03-12", dateTo: "2027-03-12" } } }] },
    { text: "Listo, ahí está la del 12." },
  ];

  it("ahorro cercano: se avisa una sola vez por búsqueda, con el umbral configurado", async () => {
    const first = run(queryCheapestOn12(), { state: near(), savingsThresholdUsd: 50 });
    const r1 = await first.p;
    expect(r1.initiatives).toEqual([expect.objectContaining({ kind: "savings", text: expect.stringMatching(/saliendo el 13\/03 sale US\$ 100 menos/) })]);
    expect(first.events.some((e) => e.type === "initiative")).toBe(true);
    const r2 = await run(queryCheapestOn12(), { state: r1.state, savingsThresholdUsd: 50 }).p;
    expect(r2.initiatives).toEqual([]);
    const r3 = await run(queryCheapestOn12(), { state: near(), savingsThresholdUsd: 150 }).p;
    expect(r3.initiatives).toEqual([]);
  });

  it("con el pedido vacío, la ficha se completa con lo buscado y marca lo asumido", async () => {
    const r = await run([{ tools: [{ name: "search_flights", args: { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-03-12", sources: ["ita", "google", "ignav"] } }] }, { text: "Listo." }], {
      trip: {},
      message: "TUC a AEP el 12/03",
    }).p;
    expect(r.tripFill?.patch).toMatchObject({ route: { origins: ["TUC"], destinations: ["AEP"] }, dateWindow: { start: "2027-03-12", windowDays: 1 } });
    expect(r.tripFill?.assumptions.map((a) => a.field).sort()).toEqual(["nights", "pax"]);
    // Al terminar la búsqueda, propone las 3 alternativas.
    expect(r.initiatives.some((i) => i.kind === "alternatives")).toBe(true);
  });

  it("get_quote devuelve los totales del sistema y el borrador queda pendiente, sin tocar nada", async () => {
    const quote = [
      { id: "opt-a", label: "A", markupPercent: 20, rounding: 10 as const, items: [{ id: "f", kind: "flight" as const, title: "x", netUsd: 1234, pricedPax: 1, status: "confirmed" as const, source: "ignav" }] },
    ];
    const r = await run(
      [
        { tools: [{ name: "get_quote", args: {} }] },
        (ctx) => {
          const t = (ctx.results[0].output as { options: { totals: { marginTotalUsd: number; totalUsd: number } }[] }).options[0].totals;
          return { text: `Ganás US$ ${t.marginTotalUsd} sobre US$ ${t.totalUsd}.` };
        },
      ],
      { quote },
    ).p;
    // 1234 × 1,2 = 1480,8 → redondeo a 10 = 1490; ganancia 256.
    expect(r.text).toBe("Ganás US$ 256 sobre US$ 1490.");
    expect(r.accounting.guard).toBe("ok");
    expect(r.pending).toEqual([]);
  });
});

describe("ajuste 1: lo último mostrado", () => {
  const five = () =>
    stateWith([
      {
        // Id distinto de los que genera el turno (s1, s2…): un verify_price no lo pisa.
        id: "base",
        params: { adults: 2 },
        results: [1000, 1100, 1250, 1400, 1600].map((priceUsd, i) =>
          makeFlight({ date: "2027-03-12", origin: "EZE", destination: "MAD", priceUsd, flightNumber: String(i + 1) }),
        ),
      },
    ]);
  type Row = { id: string; totalUsd: number };
  const showTop3 = (): ScriptStep[] => [
    { tools: [{ name: "query_flights", args: { sort: { by: "cheapest" }, limit: 3 } }] },
    (ctx) => {
      const top = (ctx.results[0].output as { top: Row[] }).top;
      return { text: `La segunda: ${top[1].id} a US$ ${top[1].totalUsd} en total.` };
    },
  ];

  it("lo que se vio en el turno queda en el estado con total, por persona y fuente", async () => {
    const r = await run(showTop3(), { state: five() }).p;
    const shown = r.state.shown ?? [];
    expect(shown.length).toBe(3);
    expect(shown[0]).toMatchObject({ totalUsd: 1100, perPersonUsd: 550, pax: 2, source: "bookable", searchId: "base" });
    expect(shown.map((x) => x.totalUsd)).toEqual([1100, 1000, 1250]);
    const s = JSON.parse(serializeState(TRIP, r.state, { capUsd: 0.5 }));
    expect(s.lastShown[0]).toMatchObject({ id: shown[0].id, totalUsd: 1100, perPersonUsd: 550 });
  });

  it("un precio de un turno anterior pasa la guarda solo si se cita con su id", async () => {
    const r1 = await run(showTop3(), { state: five() }).p;
    const it2 = r1.state.shown![0];
    const withId = await run([{ text: `Volvemos a ${it2.id}: US$ 1.100 en total (US$ 550 por persona).` }], { state: r1.state, message: "Volvé a la segunda" }).p;
    expect(withId.accounting.guard).toBe("ok");
    const noId = await run([{ text: "Volvemos a la segunda: US$ 1.100 en total." }, { text: "Volvemos a la segunda." }], { state: r1.state, message: "Volvé a la segunda" }).p;
    expect(noId.accounting.guard).toBe("retry");
    // Otro id en la oración no habilita el precio de este.
    const other = await run([{ text: `Volvemos a ${r1.state.shown![1].id}: US$ 1.100.` }, { text: "Volvemos." }], { state: r1.state, message: "Volvé" }).p;
    expect(other.accounting.guard).toBe("retry");
  });

  it("si una re-verificación cambió el precio, vale el nuevo y el viejo ya no", async () => {
    const r1 = await run(showTop3(), { state: five() }).p;
    const id = r1.state.shown![0].id;
    const verify = await run([{ tools: [{ name: "verify_price", args: { id } }] }, { text: `${id} sigue disponible.` }], { state: r1.state, message: "¿Sigue?" }, {
      api: fakeApi({}),
    }).p;
    // La API falsa confirma al mismo precio; simulamos que cambió a 1.220.
    const last = verify.state.searches[verify.state.searches.length - 1];
    const changed = { ...verify.state, searches: [...verify.state.searches.slice(0, -1), { ...last, summary: { itineraryId: id, outcome: { status: "changed", currentUsd: 1220 } } }] };
    const s = JSON.parse(serializeState(TRIP, changed, { capUsd: 0.5 }));
    expect(s.lastShown[0]).toMatchObject({ id, totalUsd: 1220, perPersonUsd: 610, verified: "changed" });
    const old = await run([{ text: `${id}: US$ 1.100 en total.` }, { text: `${id} cambió de precio.` }], { state: changed, message: "¿Cuánto sale?" }).p;
    expect(old.accounting.guard).toBe("retry");
    const fresh = await run([{ text: `${id}: US$ 1.220 en total, US$ 610 por persona.` }], { state: changed, message: "¿Cuánto sale?" }).p;
    expect(fresh.accounting.guard).toBe("ok");
    expect(fresh.state.shown?.[0]).toMatchObject({ id, totalUsd: 1220, verified: "changed" });
  });
});

describe("ajuste 3: la ficha sigue a lo que se buscó", () => {
  const searchTo = (args: Record<string, unknown>): ScriptStep[] => [{ tools: [{ name: "search_flights", args }] }, { text: "Listo." }];

  it("si el modelo busca otra ruta y otras fechas, la ficha se sincroniza, emite el diff y marca lo no dicho", async () => {
    const t = run(searchTo({ origins: ["EZE"], destinations: ["BCN"], departureDate: "2027-04-20", returnDate: "2027-04-30", adults: 2 }), { message: "Probá Barcelona" });
    const r = await t.p;
    expect(r.tripFill?.patch).toEqual({
      route: { origins: ["EZE"], destinations: ["BCN"] },
      dateWindow: { start: "2027-04-20", windowDays: 1 },
      nightsRange: { min: 10, max: 10 },
    });
    expect(r.tripFill?.diff).toEqual(expect.arrayContaining([expect.stringMatching(/^Destinos: MAD → BCN/), expect.stringMatching(/^Salida:/), expect.stringMatching(/^Noches:/)]));
    // "Barcelona" no es "BCN" y la fecha no la dijo: quedan como supuestos.
    expect(r.tripFill?.assumptions.map((a) => a.field).sort()).toEqual(["dateWindow", "route"]);
    expect(t.events).toContainEqual({ type: "trip_fill", fill: r.tripFill });
  });

  it("buscar un subconjunto de lo cargado (un día de la ventana, los mismos pax) no toca la ficha", async () => {
    const trip = { ...TRIP, dateWindow: { start: "2027-03-10", windowDays: 10 }, nightsRange: { min: 7, max: 14 } };
    const r = await run(searchTo({ origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", returnDate: "2027-03-22", adults: 2 }), { trip }).p;
    expect(r.tripFill).toBeNull();
  });

  it("otros pasajeros sí cambian la ficha; lo que ya propone un update_search pendiente no se pisa", async () => {
    const r = await run(
      [
        {
          tools: [
            { name: "update_search", args: { destinations: ["LIS"] } },
            { name: "search_flights", args: { origins: ["EZE"], destinations: ["LIS"], departureDate: "2027-03-12", adults: 3 } },
          ],
        },
        { text: "Listo." },
      ],
      { message: "Lisboa, 3 adultos" },
    ).p;
    expect(r.pending.map((p) => p.action.kind)).toEqual(["apply_intent"]);
    expect(r.tripFill?.patch).toEqual({ passengers: { adults: 3, children: 0, infantsInSeat: 0, infantsOnLap: 0 } });
    expect(r.tripFill?.diff).toEqual([expect.stringMatching(/^Pasajeros:/)]);
  });
});

describe("Actividad IA: el registro del pedido", () => {
  it("qué entendió, cada tool con parámetros y resultados por fuente, por qué recomendó, tiempo y costo", async () => {
    const { p, events } = run([
      { tools: [{ name: "search_flights", args: SEARCH }] },
      (ctx) => {
        const id = (ctx.results[0].output as { searchId: string }).searchId;
        return { tools: [{ name: "query_flights", args: { searchIds: [id], sort: { by: "cheapest" }, limit: 3 } }] };
      },
      (ctx) => ({ text: `La más barata es ${(ctx.results[0].output as { top: { id: string }[] }).top[0].id}.` }),
    ]);
    const r = await p;
    const a = r.activity;
    expect(a.status).toBe("done");
    expect(a.request).toMatch(/EZE a MAD/);
    expect(a.understood.trip).toEqual(["EZE → MAD", "salida 12/03", "2 adultos"]);
    expect(a.steps.map((s) => [s.tool, s.status])).toEqual([
      ["search_flights", "ok"],
      ["query_flights", "ok"],
    ]);
    expect(a.steps[0].params).toEqual(expect.arrayContaining(["EZE → MAD", "fuentes: ITA Matrix, Google Flights"]));
    expect(Object.keys(a.steps[0].bySource ?? {}).sort()).toEqual(["gflights", "itamx"]);
    expect(a.steps[1].params).toEqual(expect.arrayContaining(["orden: más barato", "top 3"]));
    expect(a.steps[1].summary).toMatch(/cumplen/);
    expect(a.recommendation?.picks[0]).toMatchObject({ label: "Más barato", source: "reference" });
    expect(a.cost).toMatchObject({ providerUsd: 0, budgetUsd: 0.5 });
    expect(a.answer).toMatchObject({ source: "ai", stoppedBy: "answer", guard: "ok" });
    // Auditoría: el paso apunta al dataset entero (no solo a lo que vio la IA), y el filtro
    // efectivo de la consulta queda para recalcular por qué quedó afuera cada fila.
    const searchId = r.state.searches[0].id;
    expect(a.steps[0].audit).toMatchObject({ searchIds: [searchId], total: r.state.searches[0].rows.length });
    const rowIds = r.state.searches[0].rows.map((x) => x.id);
    expect(a.steps[0].audit!.seenIds.length).toBeGreaterThan(0);
    expect(a.steps[0].audit!.seenIds.every((id) => rowIds.includes(id))).toBe(true);
    expect(a.steps[1].audit).toMatchObject({ searchIds: [searchId], sort: "cheapest", args: { limit: 3 } });
    expect(a.guardAudit).toMatchObject({ status: "ok", rejected: [], mentions: [] });
    // En vivo: el primer evento es el paso corriendo; el último, el pedido terminado.
    const live = events.filter((e) => e.type === "activity").map((e) => (e.type === "activity" ? e.activity : null));
    expect(live[0]?.steps[0]?.status).toBe("running");
    expect(live.at(-1)?.status).toBe("done");
    // El turnLog guarda los parámetros y el resumen (para comprobar después).
    expect(r.accounting.tools[0]).toMatchObject({ name: "search_flights", params: expect.arrayContaining(["EZE → MAD"]), results: expect.stringMatching(/itinerarios/) });
  });

  it("un plan sobre el tope queda en el registro como pasos frenados, con su estimado", async () => {
    const r = await run([{ tools: [{ name: "search_flights", args: { ...SEARCH, sources: ["ignav"] } }] }], { budgetUsd: 0 }).p;
    expect(r.activity.status).toBe("blocked");
    expect(r.activity.steps).toEqual([expect.objectContaining({ tool: "search_flights", status: "blocked", estimateUsd: 0.002 })]);
  });
});

describe("robustez: una fuente lenta no tira el turno", () => {
  it("al vencer su plazo la tool devuelve lo que llegó (Google), el turno responde y ITA sigue llenando la pestaña", async () => {
    const api = fakeApi({ itaSlowMs: 250 });
    const events: AgentEvent[] = [];
    let n = 0;
    const r = await runAgentTurn(input(), {
      model: scriptedModel([
        { tools: [{ name: "search_flights", args: SEARCH }] },
        (ctx) => {
          const o = ctx.results[0].output as { partial?: boolean; stillLoading?: string[]; itineraries: number };
          return { text: `Parcial: ${o.itineraries} itinerarios de Google; ${o.stillLoading?.join(", ")} sigue cargando.` };
        },
      ]),
      api: api.api,
      emit: (e) => events.push(e),
      newId: (x) => `${x}${++n}`,
      toolTimeoutMs: 60,
      toolHardGraceMs: 5_000,
    });
    expect(r.stoppedBy).toBe("answer");
    expect(r.toolCalls[0]).toMatchObject({ ok: true, output: { partial: true, stillLoading: ["ITA Matrix"] } });
    expect(r.text).toMatch(/ITA Matrix sigue cargando/);
    expect(r.background.pending).toBe(1);
    const atDone = events.length;
    await r.background.settled;
    // Después de la respuesta llegan los resultados de ITA a la pestaña…
    const late = events.slice(atDone);
    const lateResults = late.filter((e) => e.type === "results");
    expect(lateResults.length).toBeGreaterThan(0);
    const last = lateResults.at(-1);
    expect(last?.type === "results" && last.display.kind === "flights" && last.display.results.some((f) => f.provider === "itamx")).toBe(true);
    // …y la actividad lo dice.
    const act = late.filter((e) => e.type === "activity").at(-1);
    expect(act?.type === "activity" && act.activity.steps[0].late?.summary).toMatch(/ITA Matrix/);
  });

  it("una tool que no devuelve se corta por su plazo duro y vuelve al modelo como timeout", async () => {
    const offer = makeFlight({ date: "2027-03-12", origin: "EZE", destination: "MAD", priceUsd: 900, provider: "itamx", bookable: false });
    const state = stateWith([{ id: "s1", results: [offer] }]);
    const id = state.searches[0].rows[0].id;
    const api = fakeApi({ slowFlights: true });
    const r = await runAgentTurn(input({ state }), {
      model: scriptedModel([{ tools: [{ name: "confirm_bookable", args: { ids: [id] } }] }, { text: "Ignav no respondió a tiempo: la opción sigue como referencia." }]),
      api: api.api,
      toolTimeoutMs: 20,
      toolHardGraceMs: 20,
    });
    expect(r.toolCalls[0]).toMatchObject({ name: "confirm_bookable", ok: false });
    expect(r.toolCalls[0].error).toMatch(/no respondió/);
    expect(r.activity.steps[0].status).toBe("timeout");
    expect(r.stoppedBy).toBe("answer");
    expect(r.background.pending).toBe(0);
  });
});

describe("búsquedas del mismo paso en paralelo", () => {
  it("dos calendarios corren juntos (el paso tarda lo que el más lento) y las dos búsquedas quedan en el estado", async () => {
    const api = fakeApi({ itaSlowMs: 300 });
    const started = Date.now();
    const r = await runAgentTurn(input(), {
      model: scriptedModel([
        {
          tools: [
            { name: "price_calendar", args: { origin: "TUC", destination: "AEP", startDate: "2027-01-01", days: 7 } },
            { name: "price_calendar", args: { origin: "TUC", destination: "EZE", startDate: "2027-01-01", days: 7 } },
          ],
        },
        { text: "Listo el calendario." },
      ]),
      api: api.api,
    });
    const ms = Date.now() - started;
    expect(r.toolCalls.filter((c) => c.name === "price_calendar" && c.ok)).toHaveLength(2);
    expect(r.state.searches.filter((s) => s.tool === "price_calendar")).toHaveLength(2);
    // Cada calendario espera a ITA (300 ms); en serie serían ≥ 600 ms.
    expect(ms).toBeLessThan(550);
  });
});
