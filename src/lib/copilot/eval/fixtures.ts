/**
 * Ignav FALSO para el banco: responde al instante, sin red ni gasto, con datos
 * deterministas por fecha (así un caso puede afirmar "la escala más corta es el 17/01").
 *
 * Por cada (origen, destino, fecha) devuelve dos itinerarios de 1 escala vía COR:
 *  - "barato": escala larga (5–9 h), precio bajo; el más barato del mes es el 03/01.
 *  - "rápido": escala corta (1–2,5 h), más caro; la escala más corta del mes es el 17/01 (40 min).
 * EZE cuesta US$ 15 más que AEP (para ver que se buscan los dos aeropuertos de BUE).
 * Con `returnDate` es ida y vuelta: la vuelta espeja la ida (mismas escalas) y el precio
 * suma US$ 700, en el orden del calendario falso de ida y vuelta (~US$ 800–1.100).
 */

import type { FlightSearcher } from "@/lib/flights/cheapest";
import type { FlightResult, FlightSearchParams } from "@/lib/flights/types";

function addMinutes(isoLocal: string, minutes: number): string {
  const t = Date.parse(`${isoLocal}Z`) + minutes * 60_000;
  return new Date(t).toISOString().slice(0, 19);
}

function dayIndex(date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${date.slice(0, 8)}01T00:00:00Z`)) / 86_400_000);
}

function oneStop(
  p: FlightSearchParams,
  tag: string,
  depart: string,
  layoverMin: number,
  price: number,
): FlightResult {
  const leg1Arr = addMinutes(depart, 70);
  const leg2Dep = addMinutes(leg1Arr, layoverMin);
  const leg2Arr = addMinutes(leg2Dep, 95);
  const id = `fake-${p.origin}-${p.destination}-${p.departureDate}${p.returnDate ? `-${p.returnDate}` : ""}-${tag}`;
  const back = p.returnDate ? `${p.returnDate}${depart.slice(10)}` : null;
  const backArr1 = back ? addMinutes(back, 95) : "";
  const backDep2 = back ? addMinutes(backArr1, layoverMin) : "";
  return {
    id,
    provider: "ignav",
    bookable: true,
    ignavId: id,
    price,
    priceUsd: price,
    currency: "USD",
    outbound: {
      carrier: "AR",
      durationMinutes: 70 + layoverMin + 95,
      stops: 1,
      segments: [
        { from: p.origin, to: "COR", departsAt: depart, arrivesAt: leg1Arr, carrier: "AR", flightNumber: tag === "barato" ? "1501" : "1601", durationMinutes: 70 },
        { from: "COR", to: p.destination, departsAt: leg2Dep, arrivesAt: leg2Arr, carrier: "AR", flightNumber: tag === "barato" ? "1502" : "1602", durationMinutes: 95 },
      ],
    },
    inbound: back
      ? {
          carrier: "AR",
          durationMinutes: 70 + layoverMin + 95,
          stops: 1,
          segments: [
            { from: p.destination, to: "COR", departsAt: back, arrivesAt: backArr1, carrier: "AR", flightNumber: tag === "barato" ? "1503" : "1603", durationMinutes: 95 },
            { from: "COR", to: p.origin, departsAt: backDep2, arrivesAt: addMinutes(backDep2, 70), carrier: "AR", flightNumber: tag === "barato" ? "1504" : "1604", durationMinutes: 70 },
          ],
        }
      : null,
    bookingUrl: "",
    confidence: "confirmed",
    kind: "sellable",
  };
}

/** Itinerarios del Ignav falso para una combinación. */
export function fakeResults(p: FlightSearchParams): FlightResult[] {
  const i = dayIndex(p.departureDate);
  const extra = (p.destination === "EZE" ? 15 : 0) + (p.returnDate ? 700 : 0);
  const cheapPrice = p.departureDate.endsWith("-03") ? 61 : 90 + ((i * 13) % 40);
  const cheapLayover = 300 + ((i * 37) % 240);
  const quickLayover = p.departureDate.endsWith("-17") ? 40 : 60 + ((i * 17) % 90);
  return [
    oneStop(p, "barato", `${p.departureDate}T06:00:00`, cheapLayover, cheapPrice + extra),
    oneStop(p, "rapido", `${p.departureDate}T09:30:00`, quickLayover, 150 + i + extra),
  ];
}

/**
 * Lo mismo visto por una fuente de REFERENCIA (ITA o Google): los mismos vuelos (así se
 * emparejan con Ignav), más baratos (ITA −8 %, Google −5 %) y no reservables.
 */
export function fakeReferenceResults(p: FlightSearchParams, provider: "itamx" | "gflights"): FlightResult[] {
  const factor = provider === "itamx" ? 0.92 : 0.95;
  return fakeResults(p).map((r) => {
    const price = Math.round(r.price * factor);
    return {
      ...r,
      id: r.id.replace(/^fake-/, `${provider}-`),
      provider,
      bookable: false,
      ignavId: "",
      price,
      priceUsd: price,
      confidence: "estimated",
      kind: "reference",
    };
  });
}

/** Cliente con la forma de Ignav que cuenta las llamadas (para afirmar el costo). */
export function fakeSearcher(calls: FlightSearchParams[] = []): FlightSearcher {
  return {
    async search(p: FlightSearchParams) {
      calls.push(p);
      return fakeResults(p);
    },
  };
}
