/**
 * Comparación multi-mercado del CAMPEÓN (Fase F5).
 *
 * La misma tarifa puede valer distinto según el punto de venta. Este servicio
 * agarra UNA oferta ya elegida y la re-cotiza en unos pocos mercados, para
 * responder "¿el mismo vuelo sale más barato vendido desde otro lado?".
 *
 * Tres cosas que lo mantienen honesto:
 *
 *   1. Es ACOTADO. No barre la ventana: 1 llamada por mercado, sobre un solo
 *      itinerario. El tope (`maxMarkets`) es duro y el presupuesto manda.
 *   2. Es VERIFICADO. Cada precio alternativo sale de `verifyFlightOffer` en SU
 *      mercado. Lo que no se pudo verificar queda `kind: "reference"` con su
 *      warning — NUNCA `sellable`. Un precio de referencia no se vende.
 *   3. PARA SOLO. Si dos mercados seguidos no mejoran, corta: el tercero rara vez
 *      aporta y cada uno cuesta una llamada paga.
 *
 * El agrupado es por `productKey`: mismo itinerario + misma cabina + mismas
 * condiciones. Comparar precios de productos distintos sería mentir.
 */

import { productKey } from "./identity";
import { verifyFlightOffer } from "./verify";
import type { FlightResult, FlightSearchParams } from "./types";
import type { Pax } from "@/lib/quote/v2/types";

/** Mercados candidatos por defecto, en orden de valor esperado. */
export const DEFAULT_MARKET_PRIORITY = ["US", "ES", "BR", "CL", "MX"] as const;

/** Cuántos mercados se prueban como máximo. Tope DURO. */
export const MAX_MARKETS = 3;

/** Mercados seguidos sin mejora antes de cortar. */
const PATIENCE = 2;

export interface CompareMarketsRequest {
  offer: FlightResult;
  pax: Pax;
  /** Mercados a probar. Si no vienen, se usa la prioridad por defecto. */
  markets?: string[];
  /** Tope de mercados (se capea a MAX_MARKETS igual). */
  maxMarkets?: number;
  requestId?: string;
}

/** El resultado de probar UN mercado. */
export interface MarketQuote {
  market: string;
  /** "sellable" solo si se verificó en ese mercado. Si no, "reference". */
  kind: "sellable" | "reference";
  priceUsd: number | null;
  /** Diferencia contra el precio base. Negativo = más barato. */
  deltaUsd: number | null;
  status: "confirmed" | "changed" | "gone" | "unverifiable";
  /** La oferta re-cotizada, si se pudo. */
  offer: FlightResult | null;
  warnings: string[];
}

export interface CompareMarketsResult {
  /** Clave de producto del campeón: todo lo comparado comparte esta clave. */
  productKey: string;
  baseMarket: string;
  basePriceUsd: number;
  quotes: MarketQuote[];
  /**
   * El mejor VENDIBLE encontrado (verificado y más barato que la base). null si
   * ningún mercado mejoró de forma vendible — que es el caso normal.
   */
  bestSellable: MarketQuote | null;
  marketsTried: number;
  stoppedBy: "exhausted" | "no-improvement" | "cap";
}

/** Precio USD de una oferta, con los fallbacks del dominio. */
function usdOf(offer: FlightResult): number {
  return offer.provenance?.usd.amount ?? offer.priceUsd ?? offer.price;
}

/**
 * Mercados a probar: los pedidos (o la prioridad por defecto), sin el mercado
 * base, sin repetidos, capeados al tope duro.
 */
export function marketsToTry(
  baseMarket: string,
  requested?: string[],
  maxMarkets = MAX_MARKETS,
): string[] {
  const base = baseMarket.trim().toUpperCase();
  const source = requested?.length ? requested : [...DEFAULT_MARKET_PRIORITY];
  const seen = new Set<string>([base]);
  const out: string[] = [];
  for (const m of source) {
    const up = String(m).trim().toUpperCase();
    if (!up || seen.has(up)) continue;
    seen.add(up);
    out.push(up);
    if (out.length >= Math.min(maxMarkets, MAX_MARKETS)) break;
  }
  return out;
}

/**
 * Re-cotiza el campeón en varios mercados y devuelve la comparación normalizada
 * a USD. `customSearcher` inyecta la red (para tests); si no viene, cada
 * verificación va contra el proveedor de la oferta.
 */
export async function compareMarkets(
  req: CompareMarketsRequest,
  customSearcher?: (params: FlightSearchParams) => Promise<FlightResult[]>,
): Promise<CompareMarketsResult> {
  const baseMarket = (req.offer.provenance?.market || "AR").toUpperCase();
  const basePriceUsd = usdOf(req.offer);
  const targets = marketsToTry(baseMarket, req.markets, req.maxMarkets ?? MAX_MARKETS);

  const quotes: MarketQuote[] = [];
  let noImprove = 0;
  let stoppedBy: CompareMarketsResult["stoppedBy"] = "exhausted";

  for (const market of targets) {
    const outcome = await verifyFlightOffer(
      { offer: req.offer, pax: req.pax, market, requestId: req.requestId },
      customSearcher,
    );

    // Solo un precio verificado EN SU MERCADO es vendible. El resto es referencia.
    const verified = outcome.status === "confirmed" || outcome.status === "changed";
    const priceUsd = verified ? outcome.currentUsd : null;
    const warnings: string[] = [];
    if (!verified) {
      warnings.push(
        outcome.status === "gone"
          ? `La tarifa no aparece en el inventario de ${market}.`
          : `No se pudo verificar en ${market}: precio de referencia, no vendible.`,
      );
    }

    const quote: MarketQuote = {
      market,
      kind: verified ? "sellable" : "reference",
      priceUsd,
      deltaUsd: priceUsd !== null ? Math.round((priceUsd - basePriceUsd) * 100) / 100 : null,
      status: outcome.status,
      offer: outcome.offer,
      warnings,
    };
    quotes.push(quote);

    if (quote.kind === "sellable" && quote.deltaUsd !== null && quote.deltaUsd < 0) {
      noImprove = 0;
    } else if (++noImprove >= PATIENCE) {
      // Dos mercados seguidos sin mejorar: el tercero rara vez paga su llamada.
      stoppedBy = "no-improvement";
      break;
    }
  }

  if (stoppedBy === "exhausted" && quotes.length >= Math.min(req.maxMarkets ?? MAX_MARKETS, MAX_MARKETS)) {
    stoppedBy = "cap";
  }

  // El mejor vendible: verificado Y más barato que la base. Nunca un "reference".
  const bestSellable =
    quotes
      .filter((q) => q.kind === "sellable" && q.deltaUsd !== null && q.deltaUsd < 0)
      .sort((a, b) => (a.priceUsd ?? Infinity) - (b.priceUsd ?? Infinity))[0] ?? null;

  return {
    productKey: productKey(req.offer),
    baseMarket,
    basePriceUsd,
    quotes,
    bestSellable,
    marketsTried: quotes.length,
    stoppedBy,
  };
}
