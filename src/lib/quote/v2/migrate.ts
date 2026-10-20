/**
 * Migración de sesiones persistidas (localStorage y `.quotes/*.json`) a v2.
 *
 * Hasta el 2026-09-13 ninguna sesión llevaba versión: se reconoce v1 por su forma
 * (`selection` + `commercial`). Nunca tira: ante basura devuelve una sesión vacía.
 */

import { sanitizeThread } from "@/lib/copilot/thread";
import { sanitizeSearchState } from "@/lib/copilot/state";
import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import type { HotelSearchState, QuoteIntent } from "../session";
import { DEFAULT_PAX, itemFromFlight, itemFromHotel } from "./items";
import { initialQuoteSessionV2 } from "./reducer";
import type { Pax, QuoteItem, QuoteOption, QuoteSessionV2, Rounding } from "./types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

function paxFrom(v: unknown): Pax {
  if (!isObj(v)) return { ...DEFAULT_PAX };
  return {
    adults: Math.max(1, num(v.adults, 1)),
    children: Math.max(0, num(v.children, 0)),
    infantsInSeat: Math.max(0, num(v.infantsInSeat, 0)),
    infantsOnLap: Math.max(0, num(v.infantsOnLap, 0)),
  };
}

function hotelSearchFrom(v: unknown): HotelSearchState | null {
  if (!isObj(v) || typeof v.checkIn !== "string" || typeof v.checkOut !== "string") return null;
  return {
    checkIn: v.checkIn,
    checkOut: v.checkOut,
    guests: Math.max(1, num(v.guests, 1)),
    destination: typeof v.destination === "string" ? v.destination : undefined,
    countryCode: typeof v.countryCode === "string" ? v.countryCode : undefined,
  };
}

const ROUNDINGS: Rounding[] = [0, 1, 5, 10];

function optionFrom(v: unknown, fallbackMarkup: number): QuoteOption | null {
  if (!isObj(v) || typeof v.id !== "string" || !Array.isArray(v.items)) return null;
  const items = v.items.filter(
    (i): i is QuoteItem =>
      isObj(i) && typeof i.id === "string" && typeof i.kind === "string" && typeof i.netUsd === "number",
  );
  const rounding = ROUNDINGS.includes(v.rounding as Rounding) ? (v.rounding as Rounding) : 0;
  return {
    id: v.id,
    label: typeof v.label === "string" && v.label ? v.label : "A",
    items,
    markupPercent: num(v.markupPercent, fallbackMarkup),
    rounding,
    includes: typeof v.includes === "string" ? v.includes : undefined,
    excludes: typeof v.excludes === "string" ? v.excludes : undefined,
  };
}

/** Valida y completa una sesión que dice ser v2. */
function fromV2(raw: Obj, defaultMarkup: number): QuoteSessionV2 {
  const options = Array.isArray(raw.options)
    ? raw.options.map((o) => optionFrom(o, defaultMarkup)).filter((o): o is QuoteOption => o !== null)
    : [];
  if (options.length === 0) return initialQuoteSessionV2(defaultMarkup);
  const activeOptionId =
    typeof raw.activeOptionId === "string" && options.some((o) => o.id === raw.activeOptionId)
      ? raw.activeOptionId
      : options[0].id;
  return {
    schemaVersion: 2,
    clientName: typeof raw.clientName === "string" ? raw.clientName : undefined,
    intent: isObj(raw.intent) ? (raw.intent as QuoteIntent) : {},
    pax: paxFrom(raw.pax),
    currency: "USD",
    options,
    activeOptionId,
    hotelSearch: hotelSearchFrom(raw.hotelSearch),
    validUntil: typeof raw.validUntil === "string" ? raw.validUntil : undefined,
    clientMode: raw.clientMode === true,
    thread: sanitizeThread(raw.thread),
    copilot: sanitizeSearchState(raw.copilot),
  };
}

/** Convierte la forma v1 (1 vuelo + 1 hotel + paquete) a una opción "A". */
function fromV1(raw: Obj, defaultMarkup: number, now: string): QuoteSessionV2 {
  const commercial = isObj(raw.commercial) ? raw.commercial : {};
  const markup = num(commercial.markupPercent, defaultMarkup);
  const intent = isObj(raw.intent) ? (raw.intent as QuoteIntent) : {};
  const pax = paxFrom(intent.passengers);
  const hotelSearch = hotelSearchFrom(raw.hotelSearch);
  const selection = isObj(raw.selection) ? raw.selection : {};

  const s = initialQuoteSessionV2(markup);
  const items: QuoteItem[] = [];
  const flight = selection.flight;
  if (isObj(flight) && isObj(flight.outbound) && typeof flight.price === "number") {
    try {
      items.push(itemFromFlight(flight as unknown as FlightResult, { pax, optionMarkup: markup, now }));
    } catch {
      /* vuelo con forma rota: se descarta, no rompe la sesión */
    }
  }
  const hotel = selection.hotel;
  if (isObj(hotel) && isObj(hotel.price)) {
    try {
      items.push(itemFromHotel(hotel as unknown as HotelRate, { search: hotelSearch, optionMarkup: markup, now }));
    } catch {
      /* idem */
    }
  }
  return {
    ...s,
    intent,
    pax,
    hotelSearch,
    options: [{ ...s.options[0], items }],
  };
}

/**
 * Lleva cualquier sesión persistida a v2. `defaultMarkup` se usa si el snapshot no
 * trae markup; `now` es inyectable para tests.
 */
export function migrateSession(
  raw: unknown,
  defaultMarkup = 25,
  now: string = new Date().toISOString(),
): QuoteSessionV2 {
  if (!isObj(raw)) return initialQuoteSessionV2(defaultMarkup);
  if (raw.schemaVersion === 2) return fromV2(raw, defaultMarkup);
  if (isObj(raw.selection) || isObj(raw.commercial)) return fromV1(raw, defaultMarkup, now);
  return initialQuoteSessionV2(defaultMarkup);
}
