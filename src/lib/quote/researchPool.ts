/**
 * researchPool — núcleo compartido del research (Fase 1). PURO.
 *
 * Recibe itinerarios de N búsquedas (varias rutas/destinos, multi-proveedor), los
 * fusiona en un pool, y produce:
 *   - `byDestination`: un ranking DETERMINISTA por destino (cada uno con su propia
 *     normalización, por eso NO se comparan precios entre destinos en un solo score);
 *   - `champions`: el mejor de cada destino, presentados LADO A LADO (no un argmax
 *     sobre la mezcla, que degeneraría en "el destino más barato").
 *
 * Regla dura (decisión de plan): SOLO entran itinerarios `confidence: "confirmed"`.
 * Los precios estimados (barrido de referencia) sirven afuera para elegir QUÉ
 * verificar, pero NUNCA se rankean como si fueran vendibles. El motor es
 * `scoring/engine` (reproducible); acá no se inventa nada.
 */

import { score } from "@/lib/scoring/engine";
import type { PreferenceProfile, RankingResult, ScoreCandidate, ScoredCandidate } from "@/lib/scoring/types";
import type { PriceProvenance } from "@/lib/flights/provenance";

/**
 * Metros multi-aeropuerto: colapsan varios IATA a una ciudad canónica para que el
 * research no parta un mismo destino en dos columnas (MIA/FLL, EZE/AEP, ...). Es un
 * mapa chico y explícito; lo desconocido queda como su propio código.
 */
export const AIRPORT_CITY: Record<string, string> = {
  // Buenos Aires
  EZE: "BUE",
  AEP: "BUE",
  // Nueva York
  JFK: "NYC",
  EWR: "NYC",
  LGA: "NYC",
  // Londres
  LHR: "LON",
  LGW: "LON",
  STN: "LON",
  LCY: "LON",
  // Roma
  FCO: "ROM",
  CIA: "ROM",
  // París
  CDG: "PAR",
  ORY: "PAR",
  // Milán
  MXP: "MIL",
  LIN: "MIL",
  BGY: "MIL",
  // San Pablo
  GRU: "SAO",
  CGH: "SAO",
  VCP: "SAO",
};

/** Ciudad canónica de un IATA (metro si lo conocemos; si no, el propio código). */
export function canonicalDestination(iata: string): string {
  const code = (iata || "").trim().toUpperCase();
  return AIRPORT_CITY[code] ?? code;
}

/** Datos de presentación de un itinerario del pool (sin depender de FlightResult). */
export interface ResearchDisplay {
  origin?: string;
  /** Aeropuerto de destino REAL (antes de canonicalizar), para mostrarlo. */
  destinationAirport?: string;
  departureDate?: string;
  returnDate?: string;
  nights?: number;
  stops: number;
  durationMinutes: number | null;
  provider?: string;
}

/** Un itinerario que entra al pool. `candidate` ya viene en USD (base de comparación). */
export interface PooledItinerary {
  /** Destino tal como se buscó (IATA). Se canonicaliza al agrupar. */
  destination: string;
  candidate: ScoreCandidate;
  /** Firma para deduplicar (la calcula quien llena el pool). */
  signature: string;
  /**
   * F5: clave de PRODUCTO (mismo itinerario + cabina + condiciones), independiente
   * del mercado y del proveedor. Cuando está, manda sobre `signature` al deduplicar:
   * el mismo vuelo cotizado en AR y en US es UNA opción, la más barata de las dos,
   * no dos. La llena quien tiene el `FlightResult` a mano (ver identity.productKey).
   */
  productKey?: string;
  display: ResearchDisplay;
  /** Procedencia opcional rica con verificación (Fase F2). */
  provenance?: PriceProvenance;
}

/** Ranking de un destino + los datos de presentación por id de candidato. */
export interface DestinationRanking {
  /** Ciudad canónica (clave de agrupación). */
  destination: string;
  ranking: RankingResult;
  /** Presentación por `candidate.id` (para pintar sin FlightResult). */
  display: Record<string, ResearchDisplay>;
  /** Precio USD del mejor general del destino (para ordenar los campeones). */
  bestOverallUsd: number | null;
}

/** Hotel representativo del destino, sumado al campeón (Fase 1). */
export interface ChampionHotel {
  hotelName: string;
  stars: number | null;
  /** Precio de venta (gross) de la estadía en USD, o null si faltó FX. */
  priceUsd: number | null;
  /** Moneda original del hotel (para la nota si no se pudo convertir). */
  currency: string;
  /** Noches de la estadía (= noches del campeón). */
  nights: number;
}

/** El mejor de un destino, para la comparación lado a lado. */
export interface ResearchChampion {
  destination: string;
  scored: ScoredCandidate;
  display?: ResearchDisplay;
  /**
   * Hotel representativo del destino (Fase 1). Lo agrega la RUTA (async, fuera del
   * pool puro) para que la comparación sea vuelo+hotel, no solo vuelo. Ausente/`null`
   * si no se resolvió ciudad/país o falló la búsqueda → comparación solo-vuelo.
   */
  hotel?: ChampionHotel | null;
  /** Total vuelo+hotel en USD (campeón.priceUsd + hotel.priceUsd), o solo vuelo. */
  totalUsd?: number | null;
  /** Aviso si el hotel no entró al total (sin FX, sin geo, o sin disponibilidad). */
  currencyNote?: string;
  /** Oportunidad (Fase 1): total anormalmente bajo vs. los demás campeones. */
  opportunity?: boolean;
}

export interface ResearchPoolResult {
  /** Un ranking por destino (orden: por precio del mejor general, asc). */
  byDestination: DestinationRanking[];
  /**
   * Campeones comparados: el `bestOverall` de cada destino, ordenados por precio USD
   * ascendente. NO es un ranking cross-destino (evita el sesgo del destino barato);
   * es una lista honesta "mejor de cada uno".
   */
  champions: ResearchChampion[];
  /** El pool ya deduplicado y filtrado a confirmados. */
  pool: PooledItinerary[];
  destinationsConsidered: number;
  /** Cuántos itinerarios se descartaron por NO ser confirmados (transparencia). */
  droppedNotConfirmed: number;
  /** Cuántos se descartaron por duplicado (misma firma). */
  droppedDuplicate: number;
}

/**
 * Deduplica conservando el de MENOR `priceUsd`. Determinista ante empates (desempata
 * por id) para que el resultado sea reproducible.
 *
 * Agrupa por `productKey` si está (F5: el mismo vuelo en dos mercados es UNA opción),
 * y por `signature` si no.
 */
function dedupeBySignature(items: PooledItinerary[]): { kept: PooledItinerary[]; dropped: number } {
  const bySig = new Map<string, PooledItinerary>();
  let dropped = 0;
  for (const it of items) {
    const key = it.productKey || it.signature;
    const prev = bySig.get(key);
    if (!prev) {
      bySig.set(key, it);
      continue;
    }
    dropped++;
    const cheaper =
      it.candidate.priceUsd < prev.candidate.priceUsd ||
      (it.candidate.priceUsd === prev.candidate.priceUsd && it.candidate.id < prev.candidate.id);
    if (cheaper) bySig.set(key, it);
  }
  return { kept: [...bySig.values()], dropped };
}

/**
 * Arma el pool de research. PURO. Filtra a confirmados, deduplica, agrupa por destino
 * canónico, scorea cada destino por separado (con `profile`) y arma los campeones.
 */
export function buildResearchPool(
  inputs: PooledItinerary[],
  profile: PreferenceProfile,
): ResearchPoolResult {
  // 1) SOLO confirmados: los estimados nunca se rankean como vendibles.
  // Regla extendida F2: si la oferta provino de mercado alternativo o estructura compuesta,
  // exige además provenance.verification.status === "confirmed".
  const confirmed = inputs.filter((it) => {
    if (it.candidate.confidence !== "confirmed") return false;
    const prov = it.provenance;
    if (prov) {
      const isAltMarket =
        prov.market &&
        prov.market !== "AR" &&
        prov.warnings?.some((w) => w.code === "alt-market-unverified");
      const isComposed = prov.priceType === "composed";
      if ((isAltMarket || isComposed) && prov.verification?.status !== "confirmed") {
        return false;
      }
    }
    return true;
  });
  const droppedNotConfirmed = inputs.length - confirmed.length;

  // 2) Dedupe por firma (conserva el más barato).
  const { kept: pool, dropped: droppedDuplicate } = dedupeBySignature(confirmed);

  // 3) Agrupar por destino canónico.
  const groups = new Map<string, PooledItinerary[]>();
  for (const it of pool) {
    const dest = canonicalDestination(it.destination);
    const arr = groups.get(dest);
    if (arr) arr.push(it);
    else groups.set(dest, [it]);
  }

  // 4) Scorear cada destino por separado (normalización propia por destino).
  const byDestination: DestinationRanking[] = [];
  const champions: ResearchChampion[] = [];
  for (const [destination, items] of groups) {
    const ranking = score(items.map((i) => i.candidate), profile);
    const display: Record<string, ResearchDisplay> = {};
    for (const i of items) display[i.candidate.id] = i.display;
    const best = ranking.bestOverall;
    byDestination.push({
      destination,
      ranking,
      display,
      bestOverallUsd: best?.candidate.priceUsd ?? null,
    });
    if (best) {
      champions.push({ destination, scored: best, display: display[best.candidate.id] });
    }
  }

  // Orden estable: por precio del mejor general (asc); destinos sin ranking al final.
  byDestination.sort((a, b) => {
    const av = a.bestOverallUsd ?? Infinity;
    const bv = b.bestOverallUsd ?? Infinity;
    return av - bv || a.destination.localeCompare(b.destination);
  });
  champions.sort(
    (a, b) =>
      a.scored.candidate.priceUsd - b.scored.candidate.priceUsd ||
      a.destination.localeCompare(b.destination),
  );

  return {
    byDestination,
    champions,
    pool,
    destinationsConsidered: groups.size,
    droppedNotConfirmed,
    droppedDuplicate,
  };
}
