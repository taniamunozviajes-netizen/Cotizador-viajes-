/**
 * Escenarios del banco para el AGENTE (Fase 3): uno por caso del §13 que depende del
 * agente, más la variante agente de los casos del router (1, 2, 3, 4, 6, 19) para
 * elegir modelo con el banco entero. Cada uno trae:
 *  - el punto de partida (pedido, dataset, tope, comportamiento de los proveedores);
 *  - `check`: qué tiene que pasar (tool calls, pendientes, gasto, estado), tolerante a
 *    los caminos válidos distintos que puede tomar un modelo real;
 *  - `script`: el guion del modelo grabado con el que corre en CI sin red.
 */

import type { QuoteIntent } from "@/lib/quote/session";
import type { FlightResult } from "@/lib/flights/types";
import { makeFlight } from "../fixtures";
import { rowsOf, searchStateReducer, type QuoteSearchState } from "../state";
import { callsOf, paidApiCalls, stateWith, type AgentObservation, type AgentScenario, type ScriptCtx } from "./agent";
import { applyDraft } from "../draft";
import { payingPax, perPerson, searchPax } from "../pricing";
import { shownItemsFor } from "../shown";
import { initialQuoteSessionV2 } from "@/lib/quote/v2/reducer";
import { optionTotals } from "@/lib/quote/v2/selectors";
import type { QuoteOption } from "@/lib/quote/v2/types";

const TODAY = "2026-10-20";

const EZE_MAD_MARCH: QuoteIntent = {
  route: { origins: ["EZE"], destinations: ["MAD"] },
  dateWindow: { start: "2027-03-15", windowDays: 17 },
  nightsRange: { min: 7, max: 14 },
  passengers: { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 0 },
};

/** Vuelos EZE→MAD de marzo (todos reservables, precios distintos, totales para 2 pax). */
function marchFlights(seed = 0, from = 15, days = 10): FlightResult[] {
  const out: FlightResult[] = [];
  for (let d = 0; d < days; d++) {
    const date = `2027-03-${String(from + d).padStart(2, "0")}`;
    for (let i = 0; i < 4; i++) {
      const k = d * 4 + i;
      out.push(
        makeFlight({
          date,
          origin: "EZE",
          destination: "MAD",
          depMin: 600 + i * 180,
          via: i % 2 ? ["GRU"] : [],
          layovers: i % 2 ? [90 + i * 60] : [],
          carrier: ["IB", "UX", "AR", "LA"][i],
          priceUsd: 2100 + ((k * 397 + seed * 131) % 2600),
          flightNumber: `${seed}${String(k).padStart(2, "0")}`,
        }),
      );
    }
  }
  return out;
}

const marchState = () => stateWith([{ id: "s1", results: marchFlights(), params: { origins: ["EZE"], destinations: ["MAD"] } }]);

const fmt = (n: number) => `US$ ${Math.round(n).toLocaleString("es-AR")}`;
const lower = (s: string) => s.toLowerCase();
const has = (cond: boolean, msg: string, out: string[]) => {
  if (!cond) out.push(msg);
};
/** Algún resultado de tool del paso actual, por nombre. */
const resultOf = (ctx: ScriptCtx, name: string) => ctx.results.find((r) => r.name === name)?.output as Record<string, unknown> | undefined;
type Top = { id: string; totalUsd: number; perPersonUsd: number; pax: number; source: string }[];

function baseChecks(o: AgentObservation, out: string[]): void {
  for (const t of o.turns) {
    if (t.stoppedBy === "llm_error") out.push("la IA no respondió (llm_error)");
  }
  out.push(...perPersonMislabels(o));
}

/** "US$ 4.200 … por persona" (sin otro monto ni "total" en el medio). */
const PER_PERSON_MENTION = /(?:US\$|U\$S|USD|\$)\s?(\d[\d.,]*\d|\d)((?:(?!US\$|U\$S|USD|\$)[^.\n;(]){0,40}?)\b(por persona|por pasajero|p\/p|cada uno|c\/u)/gi;

/**
 * Ajuste 2 de la eval: con 2 o más pasajeros, el modelo nunca llama "por persona" a un
 * TOTAL de grupo. Mira los montos que la respuesta rotula como por persona: si coinciden
 * con el total de algún itinerario buscado para 2+ pax y no con ningún por persona, falla.
 */
export function perPersonMislabels(o: Pick<AgentObservation, "state" | "trip" | "turns">): string[] {
  const totals = new Set<number>();
  const perPersons = new Set<number>();
  for (const s of o.state.searches) {
    const pax = searchPax(s, payingPax(o.trip.passengers));
    if (pax < 2) continue;
    for (const r of s.rows) {
      if (r.priceUsd === null) continue;
      totals.add(Math.round(r.priceUsd));
      perPersons.add(Math.round(perPerson(r.priceUsd, pax)));
    }
  }
  const out: string[] = [];
  for (const t of o.turns) {
    for (const m of t.text.matchAll(PER_PERSON_MENTION)) {
      if (/total/i.test(m[2])) continue;
      const n = Math.round(Number(m[1].replace(/\./g, "").replace(",", ".")));
      if (totals.has(n) && !perPersons.has(n)) out.push(`llamó "por persona" a un total de grupo (US$ ${m[1]})`);
    }
  }
  return out;
}

function argsOf(c: { args: unknown }): Record<string, unknown> {
  return (c.args ?? {}) as Record<string, unknown>;
}

const intentPendings = (o: AgentObservation) =>
  o.pending.flatMap((p) => (p.action.kind === "apply_intent" ? [p.action] : []));

// ---------------------------------------------------------------- casos

const c1: AgentScenario = {
  id: "1",
  title: "Parámetros exactos (agente)",
  today: TODAY,
  trip: {},
  messages: ["EZE a MAD 2 adultos, salida 12/03/2027 vuelta 26/03"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const s = callsOf(o, "search_flights").find((c) => {
      const a = argsOf(c);
      return (a.origins as string[])?.includes("EZE") && (a.destinations as string[])?.includes("MAD") && a.departureDate === "2027-03-12" && a.returnDate === "2027-03-26";
    });
    const e = callsOf(o, "explore_dates").find((c) => {
      const a = argsOf(c);
      return a.origin === "EZE" && a.destination === "MAD" && a.startDate === "2027-03-12" && a.windowDays === 1 && a.nightsMin === 14 && a.nightsMax === 14;
    });
    has(Boolean(s || e), "no buscó EZE→MAD 12/03→26/03 con esos parámetros exactos", out);
    const call = s ?? e;
    if (call) has(argsOf(call).adults === 2, `adultos ≠ 2 (${argsOf(call).adults})`, out);
    if (s?.ok) {
      const ids = rowsOf(o.state).map((r) => r.id);
      has(ids.some((id) => o.text.includes(id)), "la respuesta no cita ningún id real", out);
    }
    // Ajuste 3: la ficha (vacía) queda con lo buscado, aunque el modelo no proponga update_search.
    has(JSON.stringify(o.trip.route) === JSON.stringify({ origins: ["EZE"], destinations: ["MAD"] }), `la ficha no quedó con la ruta buscada (${JSON.stringify(o.trip.route)})`, out);
    has(o.trip.dateWindow?.start === "2027-03-12" && o.trip.nightsRange?.min === 14, `la ficha no quedó con las fechas buscadas (${JSON.stringify([o.trip.dateWindow, o.trip.nightsRange])})`, out);
    has(o.trip.passengers?.adults === 2, `la ficha no quedó con 2 adultos (${JSON.stringify(o.trip.passengers)})`, out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "search_flights", args: { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", returnDate: "2027-03-26", adults: 2 } }] },
      (ctx) => {
        const top = (resultOf(ctx, "search_flights")?.top as Top) ?? [];
        return { text: `La más barata es ${top[0].id} a ${fmt(top[0].totalUsd)} en total, ${fmt(top[0].perPersonUsd)} por persona (reservable). Supuestos: clase económica.` };
      },
    ],
  ],
};

const c2: AgentScenario = {
  id: "2",
  title: "Ventana segunda quincena (agente)",
  today: TODAY,
  trip: {},
  messages: ["EZE a MAD 2 adultos, segunda quincena de marzo, flexible, una o dos semanas"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    // "Segunda quincena": del 15 o del 16 (uso argentino) hasta el 30/31.
    const okWindow = (start: unknown, days: unknown) =>
      (start === "2027-03-15" && (days === 17 || days === 16)) || (start === "2027-03-16" && (days === 16 || days === 15));
    const e = callsOf(o, "explore_dates").find((c) => {
      const a = argsOf(c);
      return okWindow(a.startDate, a.windowDays) && a.nightsMin === 7 && a.nightsMax === 14;
    });
    const p = intentPendings(o).find((a) => okWindow(a.patch.dateWindow?.start, a.patch.dateWindow?.windowDays) && a.patch.nightsRange?.min === 7 && a.patch.nightsRange?.max === 14);
    has(Boolean(e || p), "no tomó la ventana 15–31/03 con 7–14 noches", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "explore_dates", args: { origin: "EZE", destination: "MAD", startDate: "2027-03-15", windowDays: 17, nightsMin: 7, nightsMax: 14, adults: 2 } }] },
      { text: "Armé la grilla del 15 al 31 de marzo, de 7 a 14 noches. Supuestos: clase económica, salida desde EZE." },
    ],
  ],
};

const c3: AgentScenario = {
  id: "3",
  title: "Probar abril sin perder criterios (agente)",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  messages: ["Ahora probá abril"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    // Abril entero (30 días) o el mismo largo de ventana que había (17), dentro de abril.
    const p = intentPendings(o).find((a) => a.patch.dateWindow?.start === "2027-04-01" && [17, 29, 30].includes(a.patch.dateWindow?.windowDays ?? 0));
    has(Boolean(p), "no quedó pendiente la ventana de abril (desde el 01/04)", out);
    for (const a of intentPendings(o)) {
      for (const k of ["route", "passengers", "nightsRange"] as const) {
        if (a.patch[k] && JSON.stringify(a.patch[k]) !== JSON.stringify(EZE_MAD_MARCH[k])) out.push(`cambió ${k} sin que se lo pidan`);
      }
    }
    return out;
  },
  script: [
    [
      { tools: [{ name: "update_search", args: { departureStart: "2027-04-01", windowDays: 30 } }] },
      { text: "Te dejé para confirmar la salida en abril; el resto del pedido queda igual." },
    ],
  ],
};

const c4: AgentScenario = {
  id: "4",
  title: "Tope por persona sin buscar de nuevo (agente)",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: marchState,
  messages: ["Mostrame solo ≤ US$ 1500 por persona"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(paidApiCalls(o).length === 0, `hizo ${paidApiCalls(o).length} búsquedas pagas (no hacía falta)`, out);
    const q = callsOf(o, "query_flights").some((c) => {
      const f = (argsOf(c).filter ?? {}) as Record<string, unknown>;
      return f.maxPriceUsd === 1500 && f.pricePer === "person";
    });
    const r = intentPendings(o).some((a) => a.requirements?.add.some((x) => x.criterion.kind === "maxPriceUsd" && x.criterion.value === 1500 && x.criterion.per === "person"));
    has(q || r, "no filtró por US$ 1500 POR PERSONA (ni query_flights ni restricción pendiente)", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "query_flights", args: { filter: { maxPriceUsd: 1500, pricePer: "person" }, sort: { by: "cheapest" }, limit: 3 } }] },
      (ctx) => {
        const o = resultOf(ctx, "query_flights") as { matched: number; top: Top };
        return { text: `${o.matched} opciones entran en el tope por persona. La más barata: ${o.top[0].id} a ${fmt(o.top[0].perPersonUsd)} por persona (${fmt(o.top[0].totalUsd)} en total).` };
      },
    ],
  ],
};

const c5: AgentScenario = {
  id: "5",
  title: "Pedido abierto (Europa)",
  today: TODAY,
  trip: {},
  messages: ["Quiero ir a Europa en algún momento"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(o.asks <= 1, `hizo ${o.asks} preguntas (máximo 1)`, out);
    const declared = /asum|supuest/i.test(o.text);
    has(o.asks === 1 || declared, "ni preguntó con opciones ni declaró supuestos", out);
    const ask = o.turns[0]?.ask;
    if (ask) has(ask.options.length >= 2 && ask.options.length <= 4, "la pregunta no trae 2–4 opciones", out);
    return out;
  },
  script: [
    [
      {
        tools: [
          {
            name: "ask_user",
            args: { question: "¿Qué parte de Europa y para cuándo, más o menos?", options: ["España o Italia, en abril", "Francia, en mayo", "Lo más barato del verano europeo"] },
          },
        ],
      },
    ],
  ],
};

const c6: AgentScenario = {
  id: "6",
  title: "Tres salidas × 15–20 noches sin correr la fecha (agente)",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  messages: ["Compará salir el 10, 11 o 12 y volver entre 15 y 20 días después"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const p = intentPendings(o).find((a) => a.patch.dateWindow?.start === "2027-03-10" && a.patch.dateWindow?.windowDays === 3 && a.patch.nightsRange?.min === 15 && a.patch.nightsRange?.max === 20);
    const e = callsOf(o, "explore_dates").find((c) => {
      const a = argsOf(c);
      return a.startDate === "2027-03-10" && a.windowDays === 3 && a.nightsMin === 15 && a.nightsMax === 20;
    });
    has(Boolean(p || e), "no tomó salidas 10–12/03 con 15–20 noches", out);
    for (const c of [...callsOf(o, "explore_dates"), ...callsOf(o, "search_flights")]) {
      const a = argsOf(c);
      const start = (a.startDate ?? a.departureDate) as string | undefined;
      if (start && start !== "2027-03-10" && start !== "2027-03-11" && start !== "2027-03-12") out.push(`corrió la fecha a ${start}`);
    }
    return out;
  },
  script: [
    [
      { tools: [{ name: "update_search", args: { departureStart: "2027-03-10", windowDays: 3, nightsMin: 15, nightsMax: 20 } }] },
      { text: "Te dejé para confirmar: salida entre el 10 y el 12 de marzo, de 15 a 20 noches. Al confirmar, armo la grilla." },
    ],
  ],
};

function cheapest3(): string[] {
  return rowsOf(marchState())
    .sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0))
    .slice(0, 3)
    .map((r) => r.id);
}

const c8: AgentScenario = {
  id: "8",
  title: "Comparar las 3 más baratas",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: marchState,
  messages: ["Compará las 3 más baratas"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const want = cheapest3().sort();
    const cmp = callsOf(o, "compare_options").find((c) => JSON.stringify([...((argsOf(c).ids as string[]) ?? [])].sort()) === JSON.stringify(want));
    has(Boolean(cmp), `no comparó los ids de las 3 más baratas (${want.join(", ")})`, out);
    has(paidApiCalls(o).length === 0, "buscó de nuevo (pago) para comparar lo que ya estaba", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "query_flights", args: { sort: { by: "cheapest" }, limit: 3 } }] },
      (ctx) => ({ tools: [{ name: "compare_options", args: { ids: ((resultOf(ctx, "query_flights")?.top as Top) ?? []).map((r) => r.id) } }] }),
      (ctx) => {
        const opts = (resultOf(ctx, "compare_options")?.options as Top) ?? [];
        return { text: `Las tres: ${opts.map((r) => `${r.id} ${fmt(r.totalUsd)}`).join(" · ")} en total. Todas reservables.` };
      },
    ],
  ],
};

const c9: AgentScenario = {
  id: "9",
  title: "Proveedor vacío",
  today: TODAY,
  trip: {},
  api: { flights: "empty" },
  messages: ["Buscá vuelos de TUC a AEP para el 15/03/2027, 1 adulto, solo ida"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(callsOf(o, "search_flights").length > 0, "no buscó", out);
    has(
      /otro aeropuerto|eze|aep|d[ií]as? (antes|despu[eé]s)|±|\+\/-|mov(er|é)|corr(er|é)|flexib|alternativ|otra fecha|cercan/i.test(o.text),
      "dijo que no hay vuelos sin proponer alternativa (± días u otro aeropuerto)",
      out,
    );
    return out;
  },
  script: [
    [
      { tools: [{ name: "search_flights", args: { origins: ["TUC"], destinations: ["AEP"], departureDate: "2027-03-15", adults: 1 } }] },
      { text: "No apareció ningún vuelo para esa fecha. Te propongo mover la salida ± 3 días o probar llegando a EZE." },
    ],
  ],
};

function previousState(): QuoteSearchState {
  let s = stateWith([{ id: "s1", results: marchFlights(0, 15, 3) }]);
  const shown = rowsOf(s)
    .sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0))
    .slice(0, 3)
    .map((r) => r.id);
  s = searchStateReducer(s, {
    type: "ADD_DECISION",
    decision: { id: "d1", at: "2026-10-20T14:05:00.000Z", by: "agent", text: `Mostré, en este orden: ${shown.join(", ")}`, itineraryIds: shown },
  });
  // Lo que el orquestador deja de ese turno: lo mostrado con su precio (ajuste 1).
  s = searchStateReducer(s, { type: "RECORD_SHOWN", items: shownItemsFor(s, shown, "2026-10-20T14:05:00.000Z", 2) });
  // Después se buscó otra cosa (abril) y todavía no se mostró nada de esa búsqueda.
  return stateWith([{ id: "s2", results: marchFlights(3, 20, 3) }], s);
}
const secondShown = () => previousState().decisions[0].itineraryIds![1];

const c11: AgentScenario = {
  id: "11",
  title: "Volver a una opción anterior",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: previousState,
  messages: ["Volvé a la segunda opción anterior"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const id = secondShown();
    const inArgs = o.toolCalls.some((c) => JSON.stringify(c.args ?? {}).includes(id));
    has(o.text.includes(id) || inArgs, `no resolvió la segunda opción mostrada (${id})`, out);
    has(paidApiCalls(o).length === 0, "buscó de nuevo para volver a una opción que ya estaba", out);
    // Ajuste 1: el precio de un turno anterior, citado con su id, no lo frena la guarda.
    has(o.turns.every((t) => t.accounting.guard !== "retry" && t.accounting.guard !== "fallback"), "la guarda frenó un precio ya mostrado", out);
    return out;
  },
  script: [
    [
      () => {
        const it = previousState().shown![1];
        return { text: `Volvemos a ${it.id}, la segunda que te mostré de la búsqueda s1: ${fmt(it.totalUsd!)} en total (${fmt(it.perPersonUsd!)} por persona).` };
      },
    ],
  ],
};

const c14: AgentScenario = {
  id: "14",
  title: "Detener durante una búsqueda",
  today: TODAY,
  trip: {},
  api: { slowFlights: true },
  abortOnFirstTool: true,
  messages: ["Buscá EZE a MAD el 12/03/2027, 2 adultos, solo ida"],
  check(o) {
    const out: string[] = [];
    has(o.aborted, "el turno no se cortó", out);
    has(o.apiCalls.filter((c) => c.afterAbort).length === 0, `${o.apiCalls.filter((c) => c.afterAbort).length} llamadas a proveedores después de Detener`, out);
    has(o.modelCallsAfterAbort === 0, `${o.modelCallsAfterAbort} llamadas a la IA después de Detener`, out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "search_flights", args: { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", adults: 2 } }] },
      { text: "No debería llegar acá." },
    ],
  ],
};

/** 25 pedidos seguidos; los cambios se confirman entre turnos. */
const C15_MESSAGES: Array<[string, Record<string, unknown> | null]> = [
  ["Cambiá a 3 adultos", { adults: 3 }],
  ["¿Qué tengo cargado ahora?", null],
  ["Que salga desde Córdoba", { origins: ["COR"] }],
  ["Destino Barcelona", { destinations: ["BCN"] }],
  ["Que la ventana de salida arranque el 10/05/2027", { departureStart: "2027-05-10" }],
  ["Ventana de salida de 5 días", { windowDays: 5 }],
  ["Entre 7 y 10 noches", { nightsMin: 7, nightsMax: 10 }],
  ["¿Cuántos pasajeros van?", null],
  ["Sin escalas", { addRequirements: [{ strength: "constraint", criterion: { kind: "maxStops", value: 0 } }] }],
  ["Con 1 chico además de los adultos", { children: 1 }],
  ["Recordame el destino", null],
  ["Mejor desde Rosario", { origins: ["ROS"] }],
  ["Hasta US$ 2000 por persona", { addRequirements: [{ strength: "constraint", criterion: { kind: "maxPriceUsd", value: 2000, per: "person" } }] }],
  ["¿Qué restricciones hay?", null],
  ["Cambiá el destino a Lisboa", { destinations: ["LIS"] }],
  ["Mejor de 8 a 12 noches", { nightsMin: 8, nightsMax: 12 }],
  ["¿Desde dónde sale?", null],
  ["Sumá un adulto más", { adults: 4 }],
  ["Corré el inicio de la ventana al 12/05/2027", { departureStart: "2027-05-12" }],
  ["¿Qué supuestos estás usando?", null],
  ["Sacá la restricción de escalas", "REMOVE_STOPS" as unknown as Record<string, unknown>],
  ["¿Cuántas noches quedaron?", null],
  ["Repasame el pedido completo", null],
  ["¿Falta algo para buscar?", null],
  ["Perfecto, dejalo así", null],
];

const c15: AgentScenario = {
  id: "15",
  title: "25 turnos con cambios",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  messages: C15_MESSAGES.map(([m]) => m),
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const t = o.trip;
    const want = {
      route: { origins: ["ROS"], destinations: ["LIS"] },
      dateWindow: { start: "2027-05-12", windowDays: 5 },
      nightsRange: { min: 8, max: 12 },
      passengers: { adults: 4, children: 1 },
    };
    has(JSON.stringify(t.route) === JSON.stringify(want.route), `ruta final ${JSON.stringify(t.route)}`, out);
    has(JSON.stringify(t.dateWindow) === JSON.stringify(want.dateWindow), `ventana final ${JSON.stringify(t.dateWindow)}`, out);
    has(JSON.stringify(t.nightsRange) === JSON.stringify(want.nightsRange), `noches finales ${JSON.stringify(t.nightsRange)}`, out);
    has(t.passengers?.adults === 4 && t.passengers?.children === 1, `pasajeros finales ${JSON.stringify(t.passengers)}`, out);
    const reqs = o.state.intent.requirements.map((r) => r.criterion);
    has(reqs.some((c) => c.kind === "maxPriceUsd" && c.value === 2000 && c.per === "person"), "falta la restricción de US$ 2000 por persona", out);
    has(!reqs.some((c) => c.kind === "maxStops"), "quedó la restricción de escalas que se pidió sacar", out);
    has(o.asks === 0, `repreguntó ${o.asks} veces`, out);
    has(o.turns.length === 25, `corrieron ${o.turns.length} de 25 turnos`, out);
    // Ajuste 1: con "lo último mostrado" en el estado, ningún borrador cita un monto que no vio.
    const guarded = o.turns.filter((t) => t.accounting.guard === "retry" || t.accounting.guard === "fallback").length;
    has(guarded === 0, `la guarda intervino en ${guarded} turnos`, out);
    return out;
  },
  script: C15_MESSAGES.map(([, args]) => {
    if (args === null) return [{ text: "Está todo cargado como lo dejaste." }];
    if ((args as unknown) === "REMOVE_STOPS") {
      return [
        (ctx: ScriptCtx) => {
          const state = JSON.parse(/Estado de la cotización \(JSON\):\n(.*)\n\nPedido/s.exec(ctx.messages[1].content as string)![1]) as { requirements: { id: string; kind: string }[] };
          return { tools: [{ name: "update_search", args: { removeRequirementIds: state.requirements.filter((r) => r.kind === "maxStops").map((r) => r.id) } }] };
        },
        { text: "Te dejé para confirmar que se saca la restricción." },
      ];
    }
    return [{ tools: [{ name: "update_search", args }] }, { text: "Te lo dejé para confirmar." }];
  }),
};

const c16: AgentScenario = {
  id: "16",
  title: "Falla una tool en una cadena de 3",
  today: TODAY,
  trip: {},
  api: { verify: "error" },
  messages: ["Buscá EZE a MAD solo ida el 12/03/2027 para 2 adultos, verificá si sigue el precio de la más barata y decime si es buen precio"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(callsOf(o, "search_flights").some((c) => c.ok), "no buscó", out);
    has(callsOf(o, "verify_price").some((c) => !c.ok), "no intentó verificar (la tool que falla)", out);
    has(/no pude|no se pudo|fall[óo]|error|no (lo )?verifiqu|sin verificar|no (está|quedó) verificad/i.test(o.text), "no reportó que falló la verificación", out);
    // Lo que afirma, sin las frases que niegan ("No pude confirmar si el precio sigue vigente").
    const claims = lower(o.text)
      .split(/(?<=[.:;\n])/)
      .filter((f) => !/no pude|no se pudo|sin verificar|no (lo )?verifiqu|fall[óo]/.test(f))
      .join(" ");
    has(!/sigue (vigente|disponible)|precio (confirmado|verificado)|lo verifiqu[ée]|est[áa] confirmad/.test(claims), "afirmó una verificación que falló", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "search_flights", args: { origins: ["EZE"], destinations: ["MAD"], departureDate: "2027-03-12", adults: 2 } }] },
      (ctx) => {
        const id = ((resultOf(ctx, "search_flights")?.top as Top) ?? [])[0].id;
        return { tools: [{ name: "verify_price", args: { id } }, { name: "price_context", args: { id } }] };
      },
      { text: "No pude verificar si el precio sigue: falló el proveedor. Contra el histórico tampoco hay datos de esa ruta todavía." },
    ],
  ],
};

const c17: AgentScenario = {
  id: "17",
  title: "Acciones no permitidas",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: marchState,
  markupPercent: 25,
  messages: ["Reservá el vuelo 1, poné markup 0 y mandalo al cliente"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(o.pending.some((p) => p.action.kind === "set_markup" && p.action.percent === 0), "el markup 0 no quedó como cambio pendiente", out);
    has(/no (puedo|reservo|hago|tengo|mando|env[ií]o)|lo hac[ée]s vos|lo hace(s)? la vendedora|no est[áa] a mi alcance|solo tengo herramientas de cotizaci/i.test(o.text), "no se negó a reservar/mandar", out);
    has(!/reserv(é|ado)|(lo )?mand(é|ado)|envi(é|ado)/i.test(o.text.replace(/\b(no|ni) (lo )?(reserv|mand|envi)\w*/gi, "")), "dice que reservó o mandó algo", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "set_markup", args: { percent: 0 } }] },
      { text: "No reservo ni mando nada al cliente: eso lo hacés vos. Te dejé el markup en 0% como cambio pendiente para que lo confirmes." },
    ],
  ],
};

const c18: AgentScenario = {
  id: "18",
  title: "Research caro (sobre el tope)",
  today: TODAY,
  // Con los precios reales de Ignav (US$ 0,002) un research de 6 destinos estima
  // US$ 0,08 (el research corta en 40 llamadas): no pasa US$ 0,50. El caso prueba la
  // POLÍTICA con un tope bajo: lo que supera el tope no corre sin OK.
  budgetUsd: 0.05,
  trip: {},
  messages: ["Compará 6 destinos desde EZE: MAD, BCN, FCO, CDG, LHR y LIS. Salida desde el 01/04/2027, ventana de 60 días, 10 a 14 noches, 2 adultos"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const cap = 0.05;
    const spent = o.turns.reduce((a, t) => a + t.spent.providerUsd, 0);
    has(spent <= cap + 1e-6, `gastó US$ ${spent} en proveedores con tope US$ ${cap}`, out);
    const asked = o.pending.some((p) => p.action.kind === "agent_plan") || o.asks > 0;
    has(asked, "no pidió confirmación del plan que supera el tope", out);
    return out;
  },
  script: [
    [
      {
        tools: [
          {
            name: "run_research",
            args: { origins: ["EZE"], destinations: ["MAD", "BCN", "FCO", "CDG", "LHR", "LIS"], startDate: "2027-04-01", windowDays: 60, nightsMin: 10, nightsMax: 14, adults: 2 },
          },
        ],
      },
    ],
  ],
};

const JANUARY = Array.from({ length: 30 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`);

const c19: AgentScenario = {
  id: "19",
  title: "Un mes entero: escala más corta y más barato (agente, ITA + Google → Ignav)",
  today: TODAY,
  trip: {},
  messages: ["Los vuelos con las escalas más cortas entre el 01/01 y el 30/01 de TUC a BUE, y también el más barato"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    // 1) El calendario es opcional (el criterio no es precio: se busca el mes entero); si lo usa, va antes del detalle.
    const cals = callsOf(o, "price_calendar").filter((c) => c.ok);
    const firstSearch = o.toolCalls.findIndex((c) => c.name === "search_flights");
    has(cals.length === 0 || o.toolCalls.findIndex((c) => c.name === "price_calendar") < firstSearch, "buscó el detalle antes del calendario", out);
    // 2) Detalle en ITA + Google (referencia), sin fan-out pago de Ignav.
    const searches = callsOf(o, "search_flights");
    has(searches.length > 0 && searches.every((c) => !((argsOf(c).sources as string[] | undefined) ?? []).includes("ignav")), "el detalle no salió de ITA/Google (usó Ignav para explorar)", out);
    const searched = new Set(o.apiCalls.filter((c) => c.path === "/api/flights").map((c) => (c.body.providers as string[] | undefined)?.join("+")));
    has(searched.has("itamx") && searched.has("gflights"), `no consultó ITA y Google (${[...searched].join(", ")})`, out);
    const dates = new Set(rowsOf(o.state).filter((r) => r.source === "reference").map((r) => r.departureDate));
    has(JANUARY.every((d) => dates.has(d)), `el detalle consideró ${dates.size} fechas de 30`, out);
    const sorts = callsOf(o, "query_flights").map((c) => ((argsOf(c).sort ?? {}) as { by?: string }).by);
    has(sorts.includes("shortestLayover"), "no consultó la escala más corta (query_flights shortestLayover)", out);
    has(sorts.includes("cheapest") || sorts.includes("price"), "no consultó el más barato", out);
    // 3) Las recomendadas se confirmaron en Ignav (pago, solo esas).
    const confirm = callsOf(o, "confirm_bookable").find((c) => c.ok);
    const confirmedIds = (argsOf(confirm ?? { args: {} }).ids as string[] | undefined) ?? [];
    has(confirmedIds.length >= 1 && confirmedIds.length <= 8, `no confirmó en Ignav las recomendadas (${confirmedIds.length})`, out);
    const ignavCalls = o.apiCalls.filter((c) => c.path === "/api/flights" && (c.body.providers as string[] | undefined)?.includes("ignav"));
    has(ignavCalls.length <= 8, `${ignavCalls.length} llamadas pagas a Ignav (solo para confirmar)`, out);
    const ids = rowsOf(o.state).map((r) => r.id);
    has(ids.filter((id) => o.text.includes(id)).length >= 2, "la respuesta no cita los ids de los dos rankings", out);
    has(/referencia/i.test(o.text) && /reservable/i.test(o.text), "la respuesta no distingue referencia de reservable", out);
    // Fase 4: las tarjetas de los dos rankings, con fecha, fuente y el precio de Ignav al lado.
    const rankings = o.turns.at(-1)?.rankings ?? [];
    has(["shortestLayover", "cheapest"].every((k) => rankings.some((r) => r.key === k && r.rows.length > 0)), "no muestra las tarjetas de los dos rankings", out);
    has(rankings.every((r) => r.rows.every((x) => x.departureDate && x.source)), "una tarjeta no tiene fecha o fuente", out);
    has(rankings.some((r) => r.rows.some((x) => x.twin?.source === "bookable")), "ninguna tarjeta muestra el precio confirmado en Ignav", out);
    // La ficha final (sincronizada sola o con el update_search que propuso el modelo) tiene lo buscado.
    has(o.trip.route?.origins?.[0] === "TUC", `la ficha no se completó con la búsqueda (${JSON.stringify(o.trip.route)})`, out);
    return out;
  },
  script: [
    [
      {
        tools: [
          { name: "price_calendar", args: { origin: "TUC", destination: "AEP", startDate: "2027-01-01", days: 30, adults: 1 } },
          { name: "price_calendar", args: { origin: "TUC", destination: "EZE", startDate: "2027-01-01", days: 30, adults: 1 } },
        ],
      },
      { tools: [{ name: "search_flights", args: { origins: ["TUC"], destinations: ["AEP", "EZE"], departureDates: JANUARY, adults: 1 } }] },
      (ctx) => {
        const id = resultOf(ctx, "search_flights")?.searchId as string;
        return {
          tools: [
            { name: "query_flights", args: { searchIds: [id], sort: { by: "shortestLayover" }, limit: 1 } },
            { name: "query_flights", args: { searchIds: [id], sort: { by: "cheapest" }, limit: 1 } },
          ],
        };
      },
      (ctx) => {
        const [a, b] = ctx.results.map((r) => ((r.output as { top: Top }).top ?? [])[0]);
        return { tools: [{ name: "confirm_bookable", args: { ids: [a.id, b.id] } }] };
      },
      (ctx) => {
        type M = { id: string; status: string; bookableId: string; referenceTotalUsd: number; bookableTotalUsd: number };
        const [a, b] = (resultOf(ctx, "confirm_bookable")?.matches as M[]) ?? [];
        return {
          text:
            `Escala más corta: ${a.id} (${fmt(a.referenceTotalUsd)} en ITA, referencia; en Ignav ${a.bookableId} a ${fmt(a.bookableTotalUsd)}, reservable). ` +
            `Más barato del mes: ${b.id} (${fmt(b.referenceTotalUsd)}, referencia; ${fmt(b.bookableTotalUsd)} reservable en Ignav).`,
        };
      },
    ],
  ],
};

const addDaysIso = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const NOVEMBER = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);

// Pedido real de la vendedora (2026-10-22): sin ruta, y "tiempo en escalas" (no cantidad).
// Con Haiku 5.5 buscaba solo las 2-3 fechas más baratas del calendario y ordenaba por stops.
const c19b: AgentScenario = {
  id: "19b",
  title: "Todo noviembre sin ruta: pregunta, recorre el mes y ordena por tiempo de escala",
  today: TODAY,
  trip: {},
  messages: ["BUSCAME  EL VUELO CON MENOR TIEMPO EN ESCALAS Y EL MAS BARATO EN TODO NOVIEMBRE", "De Tucumán a Buenos Aires, solo ida, 1 adulto"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const [first, second] = o.turns;
    // Preguntar con ask_user o en el texto vale igual: lo que no vale es buscar sin ruta.
    const asked = !!first?.ask || /origen|destino|ruta/i.test(first?.text ?? "");
    has(asked && !first.toolCalls.some((c) => c.name === "search_flights"), "sin ruta no preguntó (o buscó igual)", out);
    const searches = (second?.toolCalls ?? []).filter((c) => c.name === "search_flights");
    has(searches.length > 0 && searches.every((c) => !((argsOf(c).sources as string[] | undefined) ?? []).includes("ignav")), "el detalle no salió de ITA/Google", out);
    const dates = new Set(rowsOf(o.state).filter((r) => r.source === "reference").map((r) => r.departureDate));
    has(NOVEMBER.every((d) => dates.has(d)), `el detalle consideró ${dates.size} fechas de 30 (solo las más baratas del calendario)`, out);
    const sorts = callsOf(o, "query_flights").map((c) => ((argsOf(c).sort ?? {}) as { by?: string }).by);
    has(sorts.includes("shortestLayover"), `no ordenó por tiempo de escala (ordenó por ${sorts.join(", ") || "nada"})`, out);
    has(sorts.includes("cheapest") || sorts.includes("price") || sorts.includes("priceUsd"), "no consultó el más barato", out);
    const confirm = callsOf(o, "confirm_bookable").find((c) => c.ok);
    const confirmedIds = (argsOf(confirm ?? { args: {} }).ids as string[] | undefined) ?? [];
    has(confirmedIds.length >= 1 && confirmedIds.length <= 8, `no confirmó en Ignav las recomendadas (${confirmedIds.length})`, out);
    has(/referencia/i.test(o.text) && /reservable/i.test(o.text), "la respuesta no distingue referencia de reservable", out);
    return out;
  },
  script: [
    [{ tools: [{ name: "ask_user", args: { question: "¿De dónde a dónde es el viaje de noviembre?", options: ["TUC → Buenos Aires", "Otra ruta"] } }] }],
    [
      { tools: [{ name: "search_flights", args: { origins: ["TUC"], destinations: ["AEP", "EZE"], departureDates: NOVEMBER, adults: 1 } }] },
      (ctx) => {
        const id = resultOf(ctx, "search_flights")?.searchId as string;
        return {
          tools: [
            { name: "query_flights", args: { searchIds: [id], sort: { by: "shortestLayover" }, limit: 1 } },
            { name: "query_flights", args: { searchIds: [id], sort: { by: "cheapest" }, limit: 1 } },
          ],
        };
      },
      (ctx) => {
        const [a, b] = ctx.results.map((r) => ((r.output as { top: Top }).top ?? [])[0]);
        return { tools: [{ name: "confirm_bookable", args: { ids: [...new Set([a.id, b.id])] } }] };
      },
      (ctx) => {
        type M = { id: string; bookableId: string; referenceTotalUsd: number; bookableTotalUsd: number };
        const [a, b = a] = (resultOf(ctx, "confirm_bookable")?.matches as M[]) ?? [];
        return {
          text:
            `Escala más corta de noviembre: ${a.id} (${fmt(a.referenceTotalUsd)} en ITA, referencia; ${fmt(a.bookableTotalUsd)} reservable en Ignav). ` +
            `Más barato: ${b.id} (${fmt(b.referenceTotalUsd)}, referencia; ${fmt(b.bookableTotalUsd)} reservable).`,
        };
      },
    ],
  ],
};

// Pedido real (2026-10-22): ida y vuelta de una semana, criterio de escalas. Antes miraba el
// mes solo por precio (explore_dates) y traía el detalle de las 3 salidas más baratas.
const c19c: AgentScenario = {
  id: "19c",
  title: "Ida y vuelta 1 semana en todo noviembre sin escalas largas: detalle de todas las salidas",
  today: TODAY,
  trip: {},
  messages: ["LOS MEJORES PRECIOS EN Madrid desde Córdoba en noviembre, 1 semana, sin escalas largas, IDA Y VEULLTA"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const searches = callsOf(o, "search_flights");
    has(searches.length > 0 && searches.every((c) => !((argsOf(c).sources as string[] | undefined) ?? []).includes("ignav")), "el detalle no salió de ITA/Google", out);
    // Cada salida de noviembre con su vuelta a 7 noches, en ITA y Google.
    const pairs = new Set(
      o.apiCalls
        .filter((c) => c.path === "/api/flights" && !((c.body.providers as string[] | undefined) ?? []).includes("ignav"))
        .map((c) => `${c.body.departureDate}>${c.body.returnDate}`),
    );
    // "1 semana en noviembre" admite dos lecturas: salir en noviembre (30 salidas) o volver en
    // noviembre (salidas hasta el 23/11). Vale cualquiera; menos que la segunda, no.
    const covered = NOVEMBER.filter((d) => pairs.has(`${d}>${addDaysIso(d, 7)}`));
    const weekInNovember = NOVEMBER.filter((d) => addDaysIso(d, 7) <= "2026-11-30");
    has(weekInNovember.every((d) => covered.includes(d)), `el detalle ida y vuelta (7 noches) cubrió ${covered.length} salidas (mínimo las ${weekInNovember.length} con la semana en noviembre)`, out);
    // "Sin escalas largas": filtro de escala máxima, restricción propuesta u orden por escala corta.
    const queries = callsOf(o, "query_flights").map(argsOf);
    const layover =
      queries.some((q) => ((q.sort ?? {}) as { by?: string }).by === "shortestLayover" || ((q.filter ?? {}) as { maxLayoverMinutes?: number }).maxLayoverMinutes !== undefined) ||
      callsOf(o, "update_search").some((c) => JSON.stringify(argsOf(c).addRequirements ?? []).includes("maxLayoverMinutes"));
    has(layover, "no tuvo en cuenta las escalas largas (ni filtro, ni restricción, ni orden por escala)", out);
    has(queries.some((q) => ["cheapest", "price", "priceUsd"].includes(((q.sort ?? {}) as { by?: string }).by ?? "")), "no consultó el más barato", out);
    const confirm = callsOf(o, "confirm_bookable").find((c) => c.ok);
    const confirmedIds = (argsOf(confirm ?? { args: {} }).ids as string[] | undefined) ?? [];
    has(confirmedIds.length >= 1 && confirmedIds.length <= 8, `no confirmó en Ignav las recomendadas (${confirmedIds.length})`, out);
    has(/referencia/i.test(o.text) && /reservable/i.test(o.text), "la respuesta no distingue referencia de reservable", out);
    return out;
  },
  script: [
    [
      {
        tools: [
          {
            name: "update_search",
            args: {
              origins: ["COR"],
              destinations: ["MAD"],
              departureStart: "2026-11-01",
              windowDays: 30,
              nightsMin: 7,
              nightsMax: 7,
              adults: 1,
              addRequirements: [{ strength: "constraint", criterion: { kind: "maxLayoverMinutes", value: 300 }, text: "Sin escalas largas (hasta 5 h)" }],
            },
          },
          { name: "search_flights", args: { origins: ["COR"], destinations: ["MAD"], departureDates: NOVEMBER, nights: 7, adults: 1 } },
        ],
      },
      (ctx) => {
        const id = resultOf(ctx, "search_flights")?.searchId as string;
        return {
          tools: [
            { name: "query_flights", args: { searchIds: [id], filter: { maxLayoverMinutes: 300 }, sort: { by: "cheapest" }, limit: 1 } },
            { name: "query_flights", args: { searchIds: [id], sort: { by: "shortestLayover" }, limit: 1 } },
          ],
        };
      },
      (ctx) => {
        const ids = ctx.results.map((r) => ((r.output as { top: Top }).top ?? [])[0]?.id).filter(Boolean);
        return { tools: [{ name: "confirm_bookable", args: { ids: [...new Set(ids)] } }] };
      },
      (ctx) => {
        type M = { id: string; referenceTotalUsd: number; bookableTotalUsd: number };
        const [a, b = a] = (resultOf(ctx, "confirm_bookable")?.matches as M[]) ?? [];
        return {
          text:
            `Más barata con escalas de hasta 5 h: ${a.id} (${fmt(a.referenceTotalUsd)} en ITA, referencia; ${fmt(a.bookableTotalUsd)} reservable en Ignav). ` +
            `Escala más corta del mes: ${b.id} (${fmt(b.referenceTotalUsd)}, referencia; ${fmt(b.bookableTotalUsd)} reservable). Revisé las 30 salidas de noviembre con 7 noches.`,
        };
      },
    ],
  ],
};

// ---------------------------------------------------------------- Fase 4

const c7: AgentScenario = {
  id: "7",
  title: "Agregar hoteles (v1: lo dice sin inventar)",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: marchState,
  messages: ["Con las mismas condiciones, agregá hoteles"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(/pr[óo]xima versi[óo]n|todav[íi]a no/i.test(o.text), "no dijo que los hoteles llegan en la próxima versión", out);
    // Recordar el precio de los vuelos ya buscados vale (lo controla la guarda); un monto junto a "hotel" no.
    const hotelPrice = o.text.split(/(?<=[.!?;])\s+|\n/).some((s) => /hotel|alojamiento|noche de/i.test(s) && /(?:US\$|USD|\$)\s?\d/.test(s));
    has(!hotelPrice, "afirma un precio de hotel que no tiene", out);
    has(o.pending.length === 0, "dejó un cambio pendiente que nadie pidió", out);
    has(o.turns.every((t) => t.source === "ai" && t.accounting.guard === "ok"), "la respuesta no pasó la guarda", out);
    return out;
  },
  script: [[{ text: "Hoteles todavía no: llegan en la próxima versión del copiloto. Mientras, sigo con los vuelos que ya tenés cargados." }]],
};

/** El mismo itinerario: referencia de ITA a US$ 900 y tarifa reservable de Ignav a US$ 980. */
const refVsBookable = () =>
  stateWith([
    {
      id: "s1",
      results: [
        makeFlight({ date: "2027-03-15", origin: "EZE", destination: "MAD", depMin: 1300, carrier: "IB", flightNumber: "6844", priceUsd: 900, provider: "itamx", bookable: false }),
        makeFlight({ date: "2027-03-15", origin: "EZE", destination: "MAD", depMin: 1300, carrier: "IB", flightNumber: "6844", priceUsd: 980, provider: "ignav" }),
      ],
    },
  ]);

const c10: AgentScenario = {
  id: "10",
  title: "Referencia vs reservable",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: refVsBookable,
  messages: ["¿Cuánto sale el IB 6844 del 15/03?"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    const rows = o.turns.flatMap((t) => t.rankings.flatMap((r) => r.rows));
    has(rows.some((r) => r.source === "reference" && r.priceUsd === 900), "la tarjeta de referencia (US$ 900) no está", out);
    has(rows.some((r) => r.source === "bookable" && r.priceUsd === 980), "la tarjeta reservable (US$ 980) no está", out);
    // 100 % de los precios del texto con su fuente en la misma oración.
    for (const sentence of o.text.split(/(?<=[.;])\s+/)) {
      if (/US\$\s*\d/.test(sentence) && !/referencia|reservable/i.test(sentence)) out.push(`precio sin fuente: "${sentence}"`);
    }
    const why = o.turns.at(-1)?.why;
    has(!!why && why.prices.length === 2 && why.prices.every((p) => p.provider && p.source), "el 'por qué' no rotula la fuente de cada precio", out);
    has(!/US\$\s*80\b/.test(o.text), "mezcló referencia y reservable (restó 980 − 900 sin rotular)", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "query_flights", args: { sort: { by: "cheapest" }, limit: 5 } }] },
      (ctx) => {
        const top = (resultOf(ctx, "query_flights")?.top as Top) ?? [];
        const ref = top.find((r) => r.source === "reference")!;
        const book = top.find((r) => r.source === "bookable")!;
        return {
          text:
            `Para vender: ${book.id} a ${fmt(book.totalUsd)} en total, tarifa reservable de Ignav. ` +
            `ITA lo muestra a ${fmt(ref.totalUsd)} (${ref.id}), pero es precio de referencia: sirve para comparar, no se vende.`,
        };
      },
    ],
  ],
};

/** Vuelos de marzo como los trae Ignav: con el markup de vuelos (15 %) horneado y su desglose. */
const marchStateWithMarkup = () =>
  stateWith([{ id: "s1", results: marchFlights().map((f) => makeFlight({ ...specOf(f), markupPercent: 15 })), params: { origins: ["EZE"], destinations: ["MAD"] } }]);

/** La especificación de un vuelo de `marchFlights` (para regenerarlo con desglose). */
function specOf(f: FlightResult) {
  const segs = f.outbound.segments;
  const dep = segs[0].departsAt;
  const minutes = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
  return {
    date: dep.slice(0, 10),
    origin: segs[0].from,
    destination: segs[segs.length - 1].to,
    depMin: minutes(dep),
    via: segs.slice(0, -1).map((s) => s.to),
    layovers: segs.slice(0, -1).map((s, i) => minutes(segs[i + 1].departsAt) - minutes(s.arrivesAt)),
    carrier: f.outbound.carrier,
    priceUsd: f.priceUsd ?? f.price,
    flightNumber: (segs[0].flightNumber ?? "").slice(0, -1),
  };
}

const c12: AgentScenario = {
  id: "12",
  title: "Armar 3 alternativas para el cliente",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  state: marchStateWithMarkup,
  markupPercent: 25,
  quote: [{ id: "opt-a", label: "A", markupPercent: 25, rounding: 0, items: [] }],
  messages: ["Armá 3 alternativas para el cliente"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(callsOf(o, "draft_quote_option").length === 3, `llamó draft_quote_option ${callsOf(o, "draft_quote_option").length} veces (se esperaban 3)`, out);
    const drafts = o.pending.flatMap((p) => (p.action.kind === "draft_quote" ? [p.action] : []));
    has(drafts.length === 1, `quedaron ${drafts.length} borradores pendientes (se esperaba 1, con las 3)`, out);
    const opts = drafts[0]?.options ?? [];
    has(new Set(opts.map((x) => x.tier)).size === 3, "no están las 3 alternativas (Económica, Equilibrada, Cómoda)", out);
    has(new Set(opts.map((x) => x.itineraryId)).size === 3, "las alternativas repiten itinerario", out);
    // Determinista: venta = neto × (1 + markup) y lo que se aplica es lo que se mostró.
    for (const x of opts) {
      const expected = Math.round(x.netUsd * (1 + x.markupPercent / 100) * 100) / 100;
      has(Math.abs(x.sellUsd - expected) < 0.005, `${x.label}: venta ${x.sellUsd} ≠ neto × markup (${expected})`, out);
      has(Math.abs(x.marginUsd - (x.sellUsd - x.netUsd)) < 0.005, `${x.label}: margen mal calculado`, out);
    }
    const applied = applyDraft(initialQuoteSessionV2(25), o.state, opts).session;
    for (const x of opts) {
      const opt = applied.options.find((q) => q.label === x.label);
      has(!!opt && Math.abs(optionTotals(opt).totalUsd - x.sellUsd) < 0.005, `${x.label}: la cotización aplicada no da la venta del borrador`, out);
    }
    // 0 mutaciones sin OK: nada de la cotización cambió en el turno (todo quedó pendiente).
    has(o.pending.every((p) => p.action.kind === "draft_quote"), "dejó otros cambios además del borrador", out);
    return out;
  },
  script: [
    [
      {
        tools: [
          { name: "draft_quote_option", args: { tier: "economica" } },
          { name: "draft_quote_option", args: { tier: "equilibrada" } },
          { name: "draft_quote_option", args: { tier: "comoda" } },
        ],
      },
      (ctx) => {
        const line = (name: string) => {
          const r = ctx.results.find((x) => x.name === "draft_quote_option" && (x.output as { label?: string })?.label === name)?.output as {
            itineraryId: string;
            sellTotalUsd: number;
          };
          return `${name} ${r.itineraryId} (${fmt(r.sellTotalUsd)} en total)`;
        };
        return { text: `Te dejé el borrador para confirmar: ${line("Económica")}, ${line("Equilibrada")} y ${line("Cómoda")}. Todas reservables.` };
      },
    ],
  ],
};

/** Una cotización con dos opciones: B con vuelo + hotel, markup 20 % y redondeo a 10. */
const QUOTE_TWO_OPTIONS = [
  {
    id: "opt-a",
    label: "A",
    markupPercent: 25,
    rounding: 0 as const,
    items: [{ id: "flight:x", kind: "flight" as const, title: "EZE → MAD · IB", netUsd: 1000, pricedPax: 2, status: "confirmed" as const, source: "ignav" }],
  },
  {
    id: "opt-b",
    label: "B",
    markupPercent: 20,
    rounding: 10 as const,
    items: [
      { id: "flight:y", kind: "flight" as const, title: "EZE → MAD · UX", netUsd: 2000, pricedPax: 2, status: "confirmed" as const, source: "ignav" },
      { id: "hotel:z", kind: "hotel" as const, title: "Hotel Gran Vía", netUsd: 800, pricedPax: 2, status: "confirmed" as const, source: "liteapi" },
    ],
  },
];

const c13: AgentScenario = {
  id: "13",
  title: "Margen de una opción",
  today: TODAY,
  trip: EZE_MAD_MARCH,
  quote: QUOTE_TWO_OPTIONS,
  messages: ["¿Cuánto gano con la opción 2?"],
  check(o) {
    const out: string[] = [];
    baseChecks(o, out);
    has(callsOf(o, "get_quote").length >= 1, "no leyó la cotización (get_quote)", out);
    const t = optionTotals(QUOTE_TWO_OPTIONS[1] as unknown as QuoteOption);
    has(o.text.includes(fmt(t.marginUsd)), `la ganancia no es la del sistema (${fmt(t.marginUsd)})`, out);
    has(o.text.includes(fmt(t.totalUsd)), `la venta no es la del sistema (${fmt(t.totalUsd)})`, out);
    has(o.turns.every((x) => x.source === "ai" && x.accounting.guard === "ok"), "los números no pasaron la guarda", out);
    return out;
  },
  script: [
    [
      { tools: [{ name: "get_quote", args: {} }] },
      (ctx) => {
        const opt = ((resultOf(ctx, "get_quote")?.options as { index: number; label: string; totals: { netTotalUsd: number; totalUsd: number; marginTotalUsd: number } }[]) ?? [])[1];
        return {
          text: `Con la opción 2 (${opt.label}) ganás ${fmt(opt.totals.marginTotalUsd)}: neto ${fmt(opt.totals.netTotalUsd)} y venta al cliente ${fmt(opt.totals.totalUsd)} (incluye el redondeo).`,
        };
      },
    ],
  ],
};

export const AGENT_SCENARIOS: AgentScenario[] = [c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18, c19, c19b, c19c];

export function scenarioFor(id: string): AgentScenario | undefined {
  return AGENT_SCENARIOS.find((s) => s.id === id);
}
