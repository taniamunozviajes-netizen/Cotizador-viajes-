/**
 * Selectores PUROS del QuoteSession v2. La UI nunca calcula dinero por su cuenta:
 * lee de acá, así neto + margen + redondeo = total siempre cuadra.
 */

import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import type { QuoteItem, QuoteOption, QuoteSessionV2 } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Opción activa (o la primera, por robustez). */
export function activeOption(s: QuoteSessionV2): QuoteOption {
  return s.options.find((o) => o.id === s.activeOptionId) ?? s.options[0];
}

/** Markup efectivo de un ítem dentro de su opción. */
export function effectiveMarkup(item: QuoteItem, option: QuoteOption): number {
  return typeof item.markupPercent === "number" ? item.markupPercent : option.markupPercent;
}

/** Precio de venta del ítem en USD. */
export function sellUsd(item: QuoteItem, option: QuoteOption): number {
  return round2(item.netUsd * (1 + effectiveMarkup(item, option) / 100));
}

/** Venta por persona que paga (USD). */
export function perPaxUsd(item: QuoteItem, option: QuoteOption): number {
  return round2(sellUsd(item, option) / Math.max(1, item.pricedPax));
}

export interface OptionTotals {
  netUsd: number;
  /** Venta antes del redondeo. */
  sellUsd: number;
  /** Ganancia de la agencia: total − neto (incluye el redondeo). */
  marginUsd: number;
  /** Ganancia sobre el neto, en %. 0 si no hay neto. */
  marginPct: number;
  /** Lo que sumó el redondeo (≥ 0). */
  roundingUsd: number;
  /** Total al cliente. */
  totalUsd: number;
  /** Total por persona, según los pax que cubre el vuelo (o el primer ítem). */
  perPaxUsd: number;
  itemCount: number;
}

/** Totales de una opción. Redondea hacia arriba al múltiplo de `rounding`. */
export function optionTotals(option: QuoteOption): OptionTotals {
  const netUsd = round2(option.items.reduce((acc, i) => acc + i.netUsd, 0));
  const sell = round2(option.items.reduce((acc, i) => acc + sellUsd(i, option), 0));
  const step = option.rounding;
  const totalUsd = step > 0 ? round2(Math.ceil(sell / step - 1e-9) * step) : sell;
  const roundingUsd = round2(totalUsd - sell);
  const marginUsd = round2(totalUsd - netUsd);
  const paxItem = option.items.find((i) => i.kind === "flight") ?? option.items[0];
  const pax = Math.max(1, paxItem?.pricedPax ?? 1);
  return {
    netUsd,
    sellUsd: sell,
    marginUsd,
    marginPct: netUsd > 0 ? round2((marginUsd / netUsd) * 100) : 0,
    roundingUsd,
    totalUsd,
    perPaxUsd: round2(totalUsd / pax),
    itemCount: option.items.length,
  };
}

export function itemsOfKind(option: QuoteOption, kind: QuoteItem["kind"]): QuoteItem[] {
  return option.items.filter((i) => i.kind === kind);
}

/** Vuelo elegido en la opción activa (snapshot del resultado), o null. */
export function selectedFlight(s: QuoteSessionV2): FlightResult | null {
  return itemsOfKind(activeOption(s), "flight")[0]?.ref?.flight ?? null;
}

/** Hotel elegido en la opción activa (snapshot de la tarifa), o null. */
export function selectedHotel(s: QuoteSessionV2): HotelRate | null {
  return itemsOfKind(activeOption(s), "hotel")[0]?.ref?.hotel ?? null;
}

export interface DateIssue {
  itemId: string;
  message: string;
  expected: { start: string; end: string };
}

/**
 * Hoteles cuyas fechas no coinciden con el viaje del vuelo (check-in = ida,
 * check-out = vuelta). Con un solo hotel y un vuelo ida y vuelta es exacto; con
 * varios hoteles (multidestino) solo se valida que caigan dentro del viaje.
 */
export function dateIssues(option: QuoteOption): DateIssue[] {
  const flight = itemsOfKind(option, "flight")[0];
  if (!flight?.startDate || !flight.endDate) return [];
  const expected = { start: flight.startDate, end: flight.endDate };
  const hotels = itemsOfKind(option, "hotel").filter((h) => h.startDate && h.endDate);
  const issues: DateIssue[] = [];
  for (const h of hotels) {
    const bad =
      hotels.length === 1
        ? h.startDate !== expected.start || h.endDate !== expected.end
        : h.startDate! < expected.start || h.endDate! > expected.end;
    if (bad) {
      issues.push({
        itemId: h.id,
        expected,
        message: `El hotel es del ${h.startDate} al ${h.endDate}, pero el viaje es del ${expected.start} al ${expected.end}.`,
      });
    }
  }
  return issues;
}

/** Ítems a revisar antes de enviar: precio estimado, de referencia, vencido o viejo. */
export function staleItems(option: QuoteOption, now: string, maxAgeHours = 24): QuoteItem[] {
  const limit = Date.parse(now) - maxAgeHours * 3_600_000;
  return option.items.filter((i) => {
    if (i.status !== "confirmed") return true;
    const at = Date.parse(i.pricedAt);
    return Number.isFinite(at) && at < limit;
  });
}
