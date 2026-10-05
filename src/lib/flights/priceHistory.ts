import fs from "node:fs";
import path from "node:path";
import type { FlightResult } from "./types";
import { flightItineraryKey } from "./identity";
import { dataPath } from "@/lib/dataDir";

export interface PriceObservation {
  itineraryKey: string;
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  priceUsd: number;
  currency: string;
  rawPrice: number;
  provider: string;
  market: string;
  observedAt: string;
  kind: "sellable" | "reference";
  confidence: "estimated" | "confirmed";
}

const DEFAULT_FILE = dataPath(".metrics", "price-history.jsonl");

export function createPriceHistoryStore(file: string = DEFAULT_FILE) {
  return {
    recordObservation(obs: PriceObservation): void {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify(obs) + "\n", "utf8");
      } catch {
        /* best-effort: disco lleno o permisos nunca deben tumbar una cotización */
      }
    },

    recordFlights(flights: readonly FlightResult[], market = "AR"): void {
      const now = new Date().toISOString();
      for (const f of flights) {
        const priceUsd = f.provenance?.usd?.amount ?? f.priceUsd ?? f.price;
        if (!(priceUsd > 0)) continue;

        const obs: PriceObservation = {
          itineraryKey: flightItineraryKey(f),
          origin: f.outbound?.segments?.[0]?.from ?? "",
          destination: f.outbound?.segments?.at(-1)?.to ?? "",
          departureDate: f.outbound?.segments?.[0]?.departsAt?.slice(0, 10) ?? "",
          returnDate: f.inbound?.segments?.[0]?.departsAt?.slice(0, 10),
          priceUsd,
          currency: f.currency,
          rawPrice: f.price,
          provider: f.provider,
          market: f.provenance?.market ?? market,
          observedAt: now,
          kind: f.provenance?.kind ?? f.kind ?? (f.bookable ? "sellable" : "reference"),
          confidence:
            f.provenance?.confidence ?? f.confidence ?? (f.bookable ? "confirmed" : "estimated"),
        };

        this.recordObservation(obs);
      }
    },

    /**
     * Filas de un barrido de calendario (referencia): el más barato por
     * (salida, noches). No traen itinerario; la clave es ruta + fechas.
     */
    recordReferenceRows(
      rows: ReadonlyArray<{ departureDate: string; nights: number; price: number; currency?: string | null; priceUsd?: number | null }>,
      ctx: { origin: string; destination: string; market: string; provider: string },
    ): void {
      const now = new Date().toISOString();
      for (const r of rows) {
        const priceUsd = r.priceUsd ?? null;
        if (priceUsd === null || !(priceUsd > 0)) continue;
        const [y, m, d] = r.departureDate.split("-").map(Number);
        const returnDate = new Date(Date.UTC(y, m - 1, d + r.nights)).toISOString().slice(0, 10);
        this.recordObservation({
          itineraryKey: `cal|${ctx.origin}|${ctx.destination}|${r.departureDate}|${returnDate}`,
          origin: ctx.origin,
          destination: ctx.destination,
          departureDate: r.departureDate,
          returnDate,
          priceUsd,
          currency: r.currency ?? "USD",
          rawPrice: r.price,
          provider: ctx.provider,
          market: ctx.market,
          observedAt: now,
          kind: "reference",
          confidence: "estimated",
        });
      }
    },

    read(route?: { origin: string; destination: string }): PriceObservation[] {
      try {
        if (!fs.existsSync(file)) return [];
        return fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => {
            try {
              return JSON.parse(l) as PriceObservation;
            } catch {
              return null;
            }
          })
          .filter((r): r is PriceObservation => {
            if (!r) return false;
            if (route) {
              return (
                r.origin.toUpperCase() === route.origin.toUpperCase() &&
                r.destination.toUpperCase() === route.destination.toUpperCase()
              );
            }
            return true;
          });
      } catch {
        return [];
      }
    },
  };
}

export const priceHistoryStore = createPriceHistoryStore();
