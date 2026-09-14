/**
 * Ayudas PURAS del quote builder: qué falta en una opción, cómo se nombra a los
 * pasajeros y cuándo hay algo que vale la pena guardar.
 */

import { legEndpoints } from "@/lib/flights/format";
import { daysBetween } from "../package";
import { itemsOfKind } from "./selectors";
import type { ItemKind, Pax, QuoteOption, QuoteSessionV2 } from "./types";

export interface SuggestedSlot {
  kind: Extract<ItemKind, "transfer" | "insurance" | "extra">;
  title: string;
  meta: string;
}

/**
 * Huecos típicos de un paquete según el itinerario: con vuelo falta el traslado y el
 * seguro. Solo sugiere lo que no está cargado; nunca inventa precios.
 */
export function suggestedSlots(option: QuoteOption): SuggestedSlot[] {
  const flight = itemsOfKind(option, "flight")[0];
  const f = flight?.ref?.flight;
  if (!flight) return [];
  const out: SuggestedSlot[] = [];
  const to = f ? legEndpoints(f.outbound).to : "";
  const hotel = itemsOfKind(option, "hotel")[0];

  if (itemsOfKind(option, "transfer").length === 0) {
    out.push({
      kind: "transfer",
      title: `Traslados ${to || "aeropuerto"} ⇄ ${hotel ? hotel.title.split(" · ")[0] : "hotel"}`,
      meta: f?.inbound ? "ida y vuelta" : "llegada",
    });
  }
  if (itemsOfKind(option, "insurance").length === 0 && flight.startDate) {
    const days = flight.endDate ? daysBetween(flight.startDate, flight.endDate) + 1 : 0;
    out.push({
      kind: "insurance",
      title: "Asistencia al viajero",
      meta: days > 0 ? `${days} días` : "",
    });
  }
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 adultos · 1 niño · 1 infante". */
export function paxLabel(pax: Pax): string {
  const infants = pax.infantsInSeat + pax.infantsOnLap;
  return [
    pax.adults > 0 ? plural(pax.adults, "adulto", "adultos") : "",
    pax.children > 0 ? plural(pax.children, "niño", "niños") : "",
    infants > 0 ? plural(infants, "infante", "infantes") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "recién", "hace 12 min", "hace 3 h", "hace 2 días". */
export function ageLabel(fromIso: string, nowMs: number): string {
  const at = Date.parse(fromIso);
  if (!Number.isFinite(at)) return "";
  const min = Math.max(0, Math.round((nowMs - at) / 60_000));
  if (min < 2) return "recién";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return `hace ${d} ${d === 1 ? "día" : "días"}`;
}

/** El precio más viejo de la opción (ISO), para "precios verificados hace…". */
export function oldestPricedAt(option: QuoteOption): string | null {
  const times = option.items.map((i) => i.pricedAt).filter((t) => Number.isFinite(Date.parse(t)));
  return times.length ? times.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b)) : null;
}

/** ¿Hay algo que valga la pena autoguardar? Ítems o al menos un destino pedido. */
export function hasSaveableContent(s: QuoteSessionV2): boolean {
  return s.options.some((o) => o.items.length > 0) || Boolean(s.intent.route?.destinations?.length);
}

/**
 * Huella de lo que se guarda. El modo cliente es una preferencia de pantalla, no un
 * cambio de la cotización: no dispara el autoguardado.
 */
export function saveFingerprint(s: QuoteSessionV2): string {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { clientMode, ...rest } = s;
  return JSON.stringify(rest);
}
