/**
 * Datos sintéticos DETERMINISTAS para los tests del copiloto: un mes de vuelos
 * (N días × M itinerarios) con aerolíneas, escalas, horarios y fuentes variadas.
 */

import type { FlightResult, FlightSegment } from "@/lib/flights/types";

/** Generador congruencial: misma semilla → mismos datos. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function at(date: string, minutes: number): string {
  const day = addDays(date, Math.floor(minutes / 1440));
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${day}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`;
}

export interface FlightSpec {
  date: string;
  origin?: string;
  destination?: string;
  /** Minutos desde 00:00 de la salida. */
  depMin?: number;
  /** Aeropuertos de conexión, en orden. */
  via?: string[];
  /** Minutos de cada escala (uno por aeropuerto de `via`). */
  layovers?: number[];
  carrier?: string;
  priceUsd?: number;
  provider?: string;
  bookable?: boolean;
  flightNumber?: string;
  checkedBags?: number;
  /** Markup horneado en la búsqueda (%): el precio es el bruto y trae desglose neto/venta. */
  markupPercent?: number;
}

/** Un FlightResult de solo ida con las escalas pedidas (cada tramo dura 80 min). */
export function makeFlight(spec: FlightSpec): FlightResult {
  const origin = spec.origin ?? "TUC";
  const destination = spec.destination ?? "AEP";
  const via = spec.via ?? [];
  const stops = [origin, ...via, destination];
  const carrier = spec.carrier ?? "AR";
  const fn = spec.flightNumber ?? String(1000 + Math.floor((spec.depMin ?? 360) / 5));
  const segments: FlightSegment[] = [];
  let t = spec.depMin ?? 360;
  for (let i = 0; i < stops.length - 1; i++) {
    segments.push({
      from: stops[i],
      to: stops[i + 1],
      departsAt: at(spec.date, t),
      arrivesAt: at(spec.date, t + 80),
      carrier,
      flightNumber: `${fn}${i}`,
    });
    t += 80 + (spec.layovers?.[i] ?? 0);
  }
  const duration = t - (spec.depMin ?? 360);
  const provider = spec.provider ?? "ignav";
  const bookable = spec.bookable ?? provider === "ignav";
  const price = spec.priceUsd ?? 200;
  const pct = spec.markupPercent;
  const net = pct !== undefined ? Math.round((price / (1 + pct / 100)) * 100) / 100 : price;
  return {
    id: `${provider}-${spec.date}-${fn}`,
    provider,
    bookable,
    price,
    priceUsd: price,
    currency: "USD",
    ...(pct !== undefined
      ? { priceBreakdown: { net, gross: price, markup: Math.round((price - net) * 100) / 100, markupPercent: pct, currency: "USD" } }
      : {}),
    outbound: { carrier, durationMinutes: duration, stops: via.length, segments },
    inbound: null,
    bookingUrl: "",
    bags: spec.checkedBags !== undefined ? { checked: spec.checkedBags } : undefined,
  } as FlightResult;
}

const CARRIERS = ["AR", "LA", "JA", "G3"];
const VIA = ["COR", "MDZ", "SCL", "GRU", "ROS"];

/**
 * Un mes sintético: `days` fechas desde `start`, `perDay` itinerarios por fecha. ~1 de
 * cada 4 es de referencia (itamx, no reservable).
 */
export function syntheticMonth(start = "2027-01-01", days = 30, perDay = 40, seed = 7): FlightResult[] {
  const rand = rng(seed);
  const out: FlightResult[] = [];
  for (let d = 0; d < days; d++) {
    const date = addDays(start, d);
    for (let i = 0; i < perDay; i++) {
      const stopsN = Math.floor(rand() * 3);
      const via = Array.from({ length: stopsN }, (_, k) => VIA[(i + k) % VIA.length]);
      const reference = rand() < 0.25;
      out.push(
        makeFlight({
          date,
          depMin: 300 + Math.floor(rand() * 1000),
          via,
          layovers: via.map(() => 45 + Math.floor(rand() * 600)),
          carrier: CARRIERS[Math.floor(rand() * CARRIERS.length)],
          priceUsd: Math.round(90 + rand() * 400 - stopsN * 20),
          provider: reference ? "itamx" : "ignav",
          flightNumber: `${d}${pad(i)}`,
          checkedBags: rand() < 0.5 ? 1 : 0,
        }),
      );
    }
  }
  return out;
}
