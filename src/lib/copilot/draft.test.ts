import { describe, expect, it } from "vitest";
import { makeFlight } from "./fixtures";
import { stateWith } from "./eval/agent";
import { rowsOf } from "./state";
import { applyDraft, draftAlternatives, draftOption, pickTiers, staleDraftOptions } from "./draft";
import { initialQuoteSessionV2, quoteReducerV2 } from "@/lib/quote/v2/reducer";
import { itemManual } from "@/lib/quote/v2/items";
import { optionTotals } from "@/lib/quote/v2/selectors";

const AT = "2026-10-20T14:00:00.000Z";
const flights = [
  // El más barato, con una escala larga.
  makeFlight({ date: "2027-03-15", origin: "EZE", destination: "MAD", via: ["GRU"], layovers: [600], priceUsd: 900, markupPercent: 15, flightNumber: "1" }),
  // Directo y caro: el más cómodo.
  makeFlight({ date: "2027-03-15", origin: "EZE", destination: "MAD", priceUsd: 1500, markupPercent: 15, flightNumber: "2" }),
  // Una escala corta, precio intermedio.
  makeFlight({ date: "2027-03-16", origin: "EZE", destination: "MAD", via: ["GRU"], layovers: [90], priceUsd: 1000, markupPercent: 15, flightNumber: "3" }),
  // Referencia más barata que todo: nunca entra al borrador.
  makeFlight({ date: "2027-03-15", origin: "EZE", destination: "MAD", priceUsd: 700, provider: "itamx", bookable: false, flightNumber: "4" }),
];
const state = () => stateWith([{ id: "s1", results: flights }]);
const idOf = (fn: string) => rowsOf(state()).find((r) => r.offerId.endsWith(`-${fn}`))!.id;

describe("borrador Económica / Equilibrada / Cómoda", () => {
  it("cada nivel elige su itinerario, sin repetir y sin referencias", () => {
    const t = pickTiers(state());
    expect(t.economica).toBe(idOf("1"));
    expect(t.comoda).toBe(idOf("2"));
    expect(new Set(Object.values(t)).size).toBe(3);
    expect(Object.values(t)).not.toContain(idOf("4"));
  });

  it("neto, markup y venta con las funciones de la cotización (markup de vuelos horneado)", () => {
    const r = draftOption(state(), "economica", { optionMarkup: 25 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // El precio 900 es bruto con 15 % → neto 782,61; la venta es la que vio la vendedora.
    expect(r.option).toMatchObject({ label: "Económica", netUsd: 782.61, markupPercent: 15, sellUsd: 900, marginUsd: 117.39 });
  });

  it("un markup pedido explícito queda como override del ítem", () => {
    const r = draftOption(state(), "economica", { optionMarkup: 25, markupPercent: 30 });
    expect(r.ok && r.option).toMatchObject({ markupPercent: 30, sellUsd: 1017.39, markupOverride: 30 });
  });

  it("rechaza un precio de referencia y un id inexistente", () => {
    const ref = draftOption(state(), "economica", { optionMarkup: 25, itineraryId: idOf("4") });
    expect(!ref.ok && ref.error.code).toBe("reference");
    const none = draftOption(state(), "economica", { optionMarkup: 25, itineraryId: "ignav-nada" });
    expect(!none.ok && none.error.code).toBe("not_found");
    expect(draftAlternatives(stateWith([]), { optionMarkup: 25 })).toEqual([]);
  });

  it("aplicado da en la cotización exactamente lo que mostró el borrador", () => {
    const opts = draftAlternatives(state(), { optionMarkup: 25 });
    const { session, applied } = applyDraft(initialQuoteSessionV2(25), state(), opts);
    expect(applied).toEqual(["Económica", "Equilibrada", "Cómoda"]);
    // La opción A vacía se reusa; B y C se crean.
    expect(session.options.map((o) => o.label)).toEqual(["Económica", "Equilibrada", "Cómoda"]);
    for (const o of opts) {
      const opt = session.options.find((x) => x.label === o.label)!;
      expect(optionTotals(opt).totalUsd).toBe(o.sellUsd);
      expect(optionTotals(opt).netUsd).toBe(o.netUsd);
    }
  });

  it("las acciones devueltas, despachadas en orden, dan la misma cotización (la UI no reemplaza la sesión)", () => {
    const start = initialQuoteSessionV2(25);
    const { session, actions } = applyDraft(start, state(), draftAlternatives(state(), { optionMarkup: 25 }));
    expect(actions.map((a) => a.type)).toEqual(["RENAME_OPTION", "ADD_ITEM", "ADD_OPTION", "RENAME_OPTION", "ADD_ITEM", "ADD_OPTION", "RENAME_OPTION", "ADD_ITEM"]);
    expect(actions.reduce(quoteReducerV2, start)).toEqual(session);
  });

  it("si la opción activa ya tiene algo, no la pisa: agrega opciones nuevas", () => {
    let s = initialQuoteSessionV2(25);
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: itemManual("transfer", "Traslado", 50, { pax: s.pax }) });
    const { session } = applyDraft(s, state(), draftAlternatives(state(), { optionMarkup: 25 }));
    expect(session.options.map((o) => o.label)).toEqual(["A", "Económica", "Equilibrada", "Cómoda"]);
  });

  it("los precios más viejos que el TTL se re-verifican antes de cerrar", () => {
    const opts = draftAlternatives(state(), { optionMarkup: 25 }).map((o) => ({ ...o, pricedAt: AT }));
    expect(staleDraftOptions(opts, "2026-10-20T16:00:00.000Z", 6)).toHaveLength(0);
    expect(staleDraftOptions(opts, "2026-10-21T14:00:00.000Z", 6)).toHaveLength(3);
  });
});
