import { describe, expect, it } from "vitest";
import {
  EMPTY_THREAD,
  MAX_ENTRIES,
  looksLikeBrief,
  pendingProposals,
  routeInput,
  sanitizeThread,
  threadReducer,
  type ThreadEntry,
} from "./thread";

const AT = "2026-09-14T10:00:00.000Z";
const msg = (id: string, text = "hola"): ThreadEntry => ({ id, at: AT, type: "message", role: "user", text });

describe("threadReducer", () => {
  it("agrega entradas y respeta el tope", () => {
    let t = EMPTY_THREAD;
    for (let i = 0; i < MAX_ENTRIES + 5; i++) t = threadReducer(t, { type: "ADD", entry: msg(`m${i}`) });
    expect(t.entries).toHaveLength(MAX_ENTRIES);
    expect(t.entries[0].id).toBe("m5");
  });

  it("una actividad se actualiza en el lugar por runId", () => {
    let t = threadReducer(EMPTY_THREAD, { type: "UPSERT_ACTIVITY", runId: "r1", summary: "1 paso", done: false, at: AT });
    t = threadReducer(t, { type: "ADD", entry: msg("m1") });
    t = threadReducer(t, { type: "UPSERT_ACTIVITY", runId: "r1", summary: "3 pasos · listo", done: true, at: AT });
    expect(t.entries).toHaveLength(2);
    expect(t.entries[0]).toMatchObject({ type: "activity", summary: "3 pasos · listo", done: true });
  });

  it("una propuesta nueva del mismo tipo descarta la pendiente anterior", () => {
    const p = (id: string): ThreadEntry => ({ id, at: AT, type: "proposal", title: "Explorar", action: { kind: "deploy_bot" }, status: "pending" });
    let t = threadReducer(EMPTY_THREAD, { type: "ADD", entry: p("p1") });
    t = threadReducer(t, { type: "ADD", entry: p("p2") });
    expect(pendingProposals(t).map((e) => e.id)).toEqual(["p2"]);
    t = threadReducer(t, { type: "RESOLVE_PROPOSAL", id: "p2", status: "applied" });
    expect(pendingProposals(t)).toEqual([]);
    // resolver dos veces no cambia nada
    t = threadReducer(t, { type: "RESOLVE_PROPOSAL", id: "p2", status: "dismissed" });
    expect(t.entries.find((e) => e.id === "p2")).toMatchObject({ status: "applied" });
  });
});

describe("routeInput", () => {
  const withDest = { route: { origins: ["EZE"], destinations: ["MIA"] } };

  it("sin destino, lo escrito es el pedido", () => {
    expect(routeInput("Madrid en octubre", { intent: {}, hasResearch: false, hasGrid: false })).toBe("interpret");
  });

  it("un ajuste reconocible se aplica, haya o no resultados", () => {
    expect(routeInput("no puede salir un domingo", { intent: withDest, hasResearch: true, hasGrid: true })).toBe("refine");
    expect(routeInput("sin escalas", { intent: withDest, hasResearch: false, hasGrid: false })).toBe("refine");
  });

  it("una pregunta va al análisis de lo que hay en pantalla", () => {
    expect(routeInput("¿qué me conviene?", { intent: withDest, hasResearch: true, hasGrid: true })).toBe("explain-research");
    expect(routeInput("¿qué me conviene?", { intent: withDest, hasResearch: false, hasGrid: true })).toBe("grid-chat");
    expect(routeInput("¿qué me conviene?", { intent: withDest, hasResearch: false, hasGrid: false, hasFlights: true })).toBe("explain-flights");
    expect(routeInput("¿qué me conviene?", { intent: withDest, hasResearch: false, hasGrid: false })).toBe("hint");
  });

  it("un pedido nuevo completo se reinterpreta", () => {
    expect(looksLikeBrief("Roma, 2 adultos, octubre, 7 noches")).toBe(true);
    expect(looksLikeBrief("¿conviene estirar?")).toBe(false);
    expect(routeInput("Roma, 2 adultos, octubre, 7 noches", { intent: withDest, hasResearch: false, hasGrid: false })).toBe("interpret");
  });
});

describe("sanitizeThread", () => {
  it("descarta basura, vence lo pendiente y cierra actividades", () => {
    const t = sanitizeThread({
      entries: [
        msg("m1"),
        { id: "x", type: "message", role: "hacker", text: "x", at: AT },
        { id: "a1", at: AT, type: "activity", runId: "r", summary: "corriendo", done: false },
        { id: "p1", at: AT, type: "proposal", title: "Explorar", action: { kind: "deploy_bot" }, status: "pending", target: "dates" },
        { id: "p2", at: AT, type: "proposal", title: "Otra", action: { kind: "borrar_todo" }, status: "pending" },
        { id: "p3", at: AT, type: "proposal", title: "Comparar", action: { kind: "compare_structures", offerId: "off-1" }, status: "pending", target: "flights" },
        null,
      ],
    });
    expect(t?.entries.map((e) => e.id)).toEqual(["m1", "a1", "p1", "p3"]);
    expect(t?.entries[1]).toMatchObject({ done: true });
    expect(t?.entries[2]).toMatchObject({ status: "dismissed", target: "dates" });
    expect(t?.entries[3]).toMatchObject({ status: "dismissed", target: "flights", action: { kind: "compare_structures", offerId: "off-1" } });
    expect(sanitizeThread("nada")).toBeUndefined();
  });
});
