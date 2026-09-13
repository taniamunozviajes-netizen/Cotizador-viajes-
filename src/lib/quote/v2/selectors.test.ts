import { describe, expect, it } from "vitest";
import { flight, hotel, NOW, PAX2, SEARCH } from "./fixtures";
import { itemFromFlight, itemFromHotel, itemManual } from "./items";
import { initialQuoteSessionV2, quoteReducerV2 } from "./reducer";
import {
  activeOption,
  dateIssues,
  optionTotals,
  perPaxUsd,
  selectedFlight,
  selectedHotel,
  sellUsd,
  staleItems,
} from "./selectors";
import type { QuoteSessionV2 } from "./types";

function withFlightAndHotel(search = SEARCH): QuoteSessionV2 {
  let s = initialQuoteSessionV2(25);
  s = quoteReducerV2(s, { type: "ADD_ITEM", item: itemFromFlight(flight(), { pax: PAX2, optionMarkup: 25, now: NOW }) });
  s = quoteReducerV2(s, { type: "ADD_ITEM", item: itemFromHotel(hotel(), { search, optionMarkup: 25, now: NOW }) });
  return s;
}

describe("optionTotals", () => {
  it("neto + margen = total, y la venta coincide con lo mostrado en las filas", () => {
    const o = activeOption(withFlightAndHotel());
    const t = optionTotals(o);
    expect(t.netUsd).toBe(1768);
    expect(t.totalUsd).toBe(2210);
    expect(t.marginUsd).toBe(442);
    expect(t.marginPct).toBe(25);
    expect(t.roundingUsd).toBe(0);
    expect(t.perPaxUsd).toBe(1105);
    expect(t.netUsd + t.marginUsd).toBe(t.totalUsd);
    expect(sellUsd(o.items[0], o)).toBe(1240);
    expect(perPaxUsd(o.items[0], o)).toBe(620);
  });

  it("el override de markup de un ítem cambia su venta y el total", () => {
    let s = withFlightAndHotel();
    s = quoteReducerV2(s, { type: "SET_ITEM_MARKUP", itemId: "hotel:h1", percent: 10 });
    const t = optionTotals(activeOption(s));
    expect(t.totalUsd).toBe(1240 + 853.6);
  });

  it("el markup de la opción afecta a los ítems sin override", () => {
    const s = quoteReducerV2(withFlightAndHotel(), { type: "SET_OPTION_MARKUP", percent: 30 });
    expect(optionTotals(activeOption(s)).totalUsd).toBe(2298.4);
  });

  it("redondeo hacia arriba a 5 y a 10; el margen incluye el redondeo", () => {
    let s = quoteReducerV2(withFlightAndHotel(), { type: "SET_OPTION_MARKUP", percent: 30 });
    s = quoteReducerV2(s, { type: "SET_ROUNDING", rounding: 10 });
    let t = optionTotals(activeOption(s));
    expect(t.totalUsd).toBe(2300);
    expect(t.roundingUsd).toBe(1.6);
    expect(t.marginUsd).toBe(532);
    s = quoteReducerV2(s, { type: "SET_ROUNDING", rounding: 5 });
    t = optionTotals(activeOption(s));
    expect(t.totalUsd).toBe(2300);
    // un total ya múltiplo no sube
    s = quoteReducerV2(withFlightAndHotel(), { type: "SET_ROUNDING", rounding: 10 });
    expect(optionTotals(activeOption(s)).totalUsd).toBe(2210);
  });

  it("por persona con 2 adultos + 1 infante en brazos divide por 2", () => {
    const pax = { adults: 2, children: 0, infantsInSeat: 0, infantsOnLap: 1 };
    let s = initialQuoteSessionV2(25);
    s = quoteReducerV2(s, { type: "ADD_ITEM", item: itemFromFlight(flight(), { pax, optionMarkup: 25 }) });
    expect(optionTotals(activeOption(s)).perPaxUsd).toBe(620);
  });

  it("opción vacía", () => {
    const t = optionTotals(activeOption(initialQuoteSessionV2()));
    expect(t).toMatchObject({ netUsd: 0, totalUsd: 0, marginPct: 0, itemCount: 0 });
  });
});

describe("selección y avisos", () => {
  it("selectedFlight / selectedHotel devuelven los snapshots", () => {
    const s = withFlightAndHotel();
    expect(selectedFlight(s)?.id).toBe("f1");
    expect(selectedHotel(s)?.id).toBe("h1");
  });

  it("dateIssues detecta un hotel de otras fechas", () => {
    expect(dateIssues(activeOption(withFlightAndHotel()))).toEqual([]);
    const bad = withFlightAndHotel({ checkIn: "2026-09-27", checkOut: "2026-10-04", guests: 2 });
    const issues = dateIssues(activeOption(bad));
    expect(issues).toHaveLength(1);
    expect(issues[0].expected).toEqual({ start: "2026-09-20", end: "2026-09-27" });
  });

  it("staleItems marca estimados, referencias y precios viejos", () => {
    let s = withFlightAndHotel();
    s = quoteReducerV2(s, {
      type: "ADD_ITEM",
      item: itemManual("extra", "Excursión", 50, { pax: PAX2, id: "x1", now: "2026-09-10T00:00:00.000Z" }),
    });
    const stale = staleItems(activeOption(s), NOW).map((i) => i.id);
    expect(stale).toEqual(["x1"]);
  });
});
