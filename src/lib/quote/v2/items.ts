/**
 * Conversión de resultados de búsqueda (FlightResult / HotelRate) a ítems de
 * cotización. PURO: sin red ni config.
 *
 * Por qué hay lógica acá: el markup de la agencia se aplica al precio EN LA BÚSQUEDA
 * (`applyFlightPricing`, cliente de hoteles). Para que la venta del ítem sea la
 * misma que el vendedor vio en la fila, el ítem toma el neto del desglose y, si el
 * markup horneado difiere del de la opción, lo guarda como override.
 */

import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import { legEndpoints, stopsLabel } from "@/lib/flights/format";
import type { TripStructure } from "@/lib/flights/tripStructure";
import { daysBetween, flightDates } from "../package";
import type { HotelSearchState } from "../session";
import type { ItemKind, Pax, PriceStatus, QuoteItem } from "./types";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "2026-09-20" → "20 sep". */
export function shortDay(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  if (!m || !d) return date;
  return `${d} ${MONTHS[m - 1]}`;
}

/** Pasajeros que pagan tarifa: adultos + niños + infantes con asiento (mínimo 1). */
export function payingPax(pax: Pax): number {
  return Math.max(1, pax.adults + pax.children + pax.infantsInSeat);
}

export const DEFAULT_PAX: Pax = { adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 };

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * USD por unidad de la moneda del precio. Usa la tasa que ya puso el server
 * (`fxRate`); si no está, la infiere de `priceUsd/precio`; USD vale 1. null si no
 * hay forma de convertir (no se inventa una tasa).
 */
function usdPerUnit(
  currency: string,
  fxRate: number | null | undefined,
  priceUsd: number | null | undefined,
  price: number,
): number | null {
  if (typeof fxRate === "number" && fxRate > 0) return fxRate;
  if (typeof priceUsd === "number" && price > 0) return priceUsd / price;
  if (currency.toUpperCase() === "USD") return 1;
  return null;
}

/** Override de markup: solo si el horneado en la búsqueda difiere del de la opción. */
function markupOverride(baked: number | undefined, optionMarkup: number): number | undefined {
  if (typeof baked !== "number" || !Number.isFinite(baked)) return undefined;
  return Math.abs(baked - optionMarkup) < 1e-9 ? undefined : baked;
}

export function flightStatus(f: FlightResult): PriceStatus {
  if (!f.bookable || f.kind === "reference") return "reference";
  if (f.confidence === "estimated") return "estimated";
  return "confirmed";
}

export interface FlightItemOptions {
  pax: Pax;
  /** Markup de la opción destino (para decidir si hace falta override). */
  optionMarkup: number;
  now?: string;
  /** Referencia de mercado del mismo itinerario, si alguna fuente la trajo. */
  reference?: { usd: number; source: string; at?: string };
  /**
   * F6/F7-UI: la FORMA en que se armó el viaje. Si viene y es riesgosa, el
   * reducer va a exigir `ackRisks` en el ADD_ITEM — sin eso el ítem se descarta.
   */
  tripStructure?: TripStructure;
}

/** Ítem de vuelo a partir de un resultado de búsqueda. */
export function itemFromFlight(f: FlightResult, opts: FlightItemOptions): QuoteItem {
  const status = flightStatus(f);
  const breakdown = f.priceBreakdown;
  // Neto en la moneda del proveedor.
  const net = breakdown ? breakdown.net : f.price;
  // Sin desglose en un vendible no sabemos el markup horneado: el precio mostrado
  // se toma como neto con override 0 (la venta = lo que vio el vendedor).
  // Un precio de referencia no tiene markup: se le aplica el de la opción.
  const override =
    status === "reference"
      ? undefined
      : breakdown
        ? markupOverride(breakdown.markupPercent, opts.optionMarkup)
        : markupOverride(0, opts.optionMarkup);

  const rate = usdPerUnit(f.currency, f.fxRate, f.priceUsd, f.price);
  const { start, end } = flightDates(f);
  const out = legEndpoints(f.outbound);
  const dates = end ? `${shortDay(start)} – ${shortDay(end)}` : shortDay(start);

  return {
    id: `flight:${f.id}`,
    kind: "flight",
    title: `${out.from} → ${out.to} · ${f.outbound.carrier}`,
    meta: [dates, stopsLabel(f.outbound.stops).toLowerCase(), f.inbound ? "ida y vuelta" : "solo ida"]
      .filter(Boolean)
      .join(" · "),
    netUsd: round2(rate === null ? net : net * rate),
    markupPercent: override,
    pricedPax: payingPax(opts.pax),
    status,
    source: f.provider,
    pricedAt: f.fetchedAt ?? opts.now ?? new Date().toISOString(),
    reference: opts.reference,
    startDate: start || undefined,
    endDate: end || undefined,
    currencyNote: rate === null ? `Precio en ${f.currency} sin tasa a USD.` : undefined,
    ref: opts.tripStructure ? { flight: f, tripStructure: opts.tripStructure } : { flight: f },
  };
}

export interface HotelItemOptions {
  search: HotelSearchState | null;
  optionMarkup: number;
  now?: string;
}

/** Ítem de hotel a partir de una tarifa. El precio es el total de la estadía. */
export function itemFromHotel(r: HotelRate, opts: HotelItemOptions): QuoteItem {
  const rate = usdPerUnit(r.price.currency, r.fxRate, r.priceUsd, r.price.gross);
  const s = opts.search;
  const nights = s ? daysBetween(s.checkIn, s.checkOut) : 0;
  const meta = [
    s ? `${shortDay(s.checkIn)} – ${shortDay(s.checkOut)}` : "",
    nights > 0 ? `${nights} noche${nights === 1 ? "" : "s"}` : "",
    s ? `${s.guests} huésped${s.guests === 1 ? "" : "es"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    id: `hotel:${r.id}`,
    kind: "hotel",
    title: `${r.hotelName}${r.stars ? ` · ${r.stars}★` : ""}`,
    meta,
    netUsd: round2(rate === null ? r.price.net : r.price.net * rate),
    markupPercent: markupOverride(r.price.markupPercent, opts.optionMarkup),
    pricedPax: Math.max(1, s?.guests ?? 1),
    status: "confirmed",
    source: "liteapi",
    pricedAt: opts.now ?? new Date().toISOString(),
    startDate: s?.checkIn,
    endDate: s?.checkOut,
    currencyNote: rate === null ? `Precio en ${r.price.currency} sin tasa a USD.` : undefined,
    ref: {
      hotel: r,
      hotelQuery:
        s?.destination && s.countryCode
          ? { destination: s.destination, countryCode: s.countryCode, checkIn: s.checkIn, checkOut: s.checkOut, guests: s.guests }
          : undefined,
    },
  };
}

/** Ítem cargado a mano (traslado, seguro, extra). */
export function itemManual(
  kind: ItemKind,
  title: string,
  netUsd: number,
  opts: { pax: Pax; id?: string; meta?: string; now?: string },
): QuoteItem {
  const now = opts.now ?? new Date().toISOString();
  return {
    id: opts.id ?? `${kind}:${now}:${Math.random().toString(36).slice(2, 8)}`,
    kind,
    title,
    meta: opts.meta ?? "",
    netUsd: round2(netUsd),
    pricedPax: payingPax(opts.pax),
    status: "confirmed",
    source: "manual",
    pricedAt: now,
  };
}
