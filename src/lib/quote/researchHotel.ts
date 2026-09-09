/**
 * researchHotel — suma un hotel representativo a cada CAMPEÓN del research (Fase 1).
 *
 * El pool (`researchPool`) es PURO y solo compara vuelos. Este módulo vive en la
 * capa impura (lo llama la ruta): para cada campeón busca 1 hotel representativo en
 * su ciudad, con las fechas reconciliadas del propio campeón, y expone el total
 * vuelo+hotel en USD. Así la comparación de destinos deja de ser solo-vuelo.
 *
 * Cota de costo/latencia (decisión de plan): 1 hotel POR CAMPEÓN (no por celda),
 * en paralelo, con timeout por hotel y cacheado. Best-effort: si no hay ciudad/país
 * conocido, o la búsqueda falla/timeoutea, o falta FX → el campeón queda solo-vuelo
 * con una nota (nunca se inventa un número).
 *
 * El número (precio, FX, total) es SIEMPRE determinista; la IA solo lo narra.
 */

import { airportGeo } from "@/lib/flights/airportGeo";
import { convertToUsd, getFxTable } from "@/lib/pricing/fx";
import type { HotelsClient, HotelRate } from "@/lib/hotels/types";
import type { ChampionHotel, ResearchChampion } from "./researchPool";
import { opportunitySignals } from "@/lib/scoring/opportunity";

export interface EnrichHotelOptions {
  guests: number;
  market: string;
  currency: string;
  cacheTtlMs: number;
  /** Cota por hotel (ms). Default 8s. */
  perHotelMs?: number;
}

/** Corre `p` con timeout; devuelve null si se pasa del tiempo (no rechaza). */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(null);
      }
    }, ms);
    p.then((v) => {
      if (!done) {
        done = true;
        clearTimeout(t);
        resolve(v);
      }
    }).catch(() => {
      if (!done) {
        done = true;
        clearTimeout(t);
        resolve(null);
      }
    });
  });
}

/** Precio USD (gross) de una tarifa, con la tabla FX. null si no hay tasa. */
function hotelUsd(rate: HotelRate, now: number): number | null {
  const fx = convertToUsd(getFxTable(), rate.price.gross, rate.price.currency, now);
  return typeof fx.amountUsd === "number" ? fx.amountUsd : null;
}

/**
 * Busca el hotel representativo (el MÁS BARATO comparable en USD) de un campeón.
 * Devuelve `{ hotel, note }`: `hotel` null si no se pudo (con `note` explicando).
 */
async function hotelForChampion(
  champion: ResearchChampion,
  opts: EnrichHotelOptions,
  hotels: HotelsClient,
  cache: <T>(key: string, ttlMs: number, producer: () => Promise<T>) => Promise<T>,
): Promise<{ hotel: ChampionHotel | null; note?: string }> {
  const iata = champion.display?.destinationAirport ?? champion.destination;
  const geo = airportGeo(iata);
  if (!geo) return { hotel: null, note: `Sin hotel: no conozco la ciudad de ${iata}.` };

  const checkIn = champion.display?.departureDate;
  const checkOut = champion.display?.returnDate;
  if (!checkIn || !checkOut || checkOut <= checkIn) {
    return { hotel: null, note: "Sin hotel: el campeón no tiene fechas de estadía." };
  }

  const nights = Math.max(
    0,
    Math.round(
      (Date.parse(`${checkOut}T00:00:00Z`) - Date.parse(`${checkIn}T00:00:00Z`)) / 86_400_000,
    ),
  );

  const key = `research-hotel|${geo.city}|${geo.countryCode}|${checkIn}|${checkOut}|${opts.guests}|${opts.market}`;
  let rates: HotelRate[] | null;
  try {
    rates = await withTimeout(
      cache(key, opts.cacheTtlMs, () =>
        hotels.searchRates({
          destination: geo.city,
          countryCode: geo.countryCode,
          checkIn,
          checkOut,
          guests: opts.guests,
          currency: opts.currency,
          market: opts.market,
        }),
      ),
      opts.perHotelMs ?? 8_000,
    );
  } catch {
    rates = null;
  }
  if (!rates || rates.length === 0) {
    return { hotel: null, note: `Sin hotel disponible en ${geo.city} para esas fechas.` };
  }

  // Representativo = el más barato comparable en USD (determinista).
  const now = Date.now();
  const withUsd = rates.map((r) => ({ r, usd: hotelUsd(r, now) }));
  const comparable = withUsd.filter((x) => x.usd !== null) as Array<{ r: HotelRate; usd: number }>;
  const pick =
    comparable.length > 0
      ? comparable.reduce((min, x) => (x.usd < min.usd ? x : min))
      : { r: withUsd[0].r, usd: null as number | null };

  const hotel: ChampionHotel = {
    hotelName: pick.r.hotelName,
    stars: pick.r.stars ?? null,
    priceUsd: pick.usd,
    currency: pick.r.price.currency,
    nights,
  };
  const note =
    pick.usd === null
      ? `No se pudo convertir el hotel (${pick.r.price.currency}) a USD; el total muestra solo el vuelo.`
      : undefined;
  return { hotel, note };
}

/**
 * Enriquece los campeones con hotel + total vuelo+hotel en USD, y (re)marca la
 * OPORTUNIDAD sobre el total (o el vuelo si no hay total). Best-effort y en paralelo.
 * No muta la entrada: devuelve campeones nuevos.
 */
export async function enrichChampionsWithHotel(
  champions: ResearchChampion[],
  opts: EnrichHotelOptions,
  hotels: HotelsClient,
  cache: <T>(key: string, ttlMs: number, producer: () => Promise<T>) => Promise<T>,
): Promise<ResearchChampion[]> {
  const enriched = await Promise.all(
    champions.map(async (c) => {
      const flightUsd = c.scored.candidate.priceUsd;
      const { hotel, note } = await hotelForChampion(c, opts, hotels, cache);
      const totalUsd = hotel && hotel.priceUsd !== null ? flightUsd + hotel.priceUsd : flightUsd;
      return { ...c, hotel, totalUsd, currencyNote: note } as ResearchChampion;
    }),
  );

  // Oportunidad sobre el total (ventana = los campeones comparados entre sí).
  const totals = enriched.map((c) => c.totalUsd ?? null);
  const signals = opportunitySignals(totals);
  return enriched.map((c, i) => ({ ...c, opportunity: signals[i].opportunity }));
}
