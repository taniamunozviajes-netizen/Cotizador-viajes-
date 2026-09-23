/**
 * Servicio de verificación de precios de vuelos (Fase F2).
 *
 * Determina si una oferta encontrada antes (por búsqueda, grilla, calendario
 * o estrategia) sigue siendo vendible a ese precio.
 *
 * Estados:
 *   - "confirmed": la oferta sigue disponible al mismo precio (delta ~ 0).
 *   - "changed": la oferta sigue disponible pero con cambio de precio (reporta deltaUsd).
 *   - "gone": la oferta ya no existe en el inventario del proveedor.
 *   - "unverifiable": el proveedor no tiene capability de verificación (ej. fuentes de referencia).
 */

import { flightProviderById } from "./providers/registry";
import { matchFlight } from "@/lib/quote/v2/reprice";
import type { FlightResult, FlightSearchParams } from "./types";
import {
  buildVerifySearchParams,
  type VerifyOutcome,
  type VerifyRequest,
} from "./verifyParams";

export * from "./verifyParams";

/**
 * Verifica una oferta contra el proveedor correspondiente.
 */
export async function verifyFlightOffer(
  req: VerifyRequest,
  customSearcher?: (params: FlightSearchParams) => Promise<FlightResult[]>,
): Promise<VerifyOutcome> {
  const now = new Date().toISOString();
  const previousUsd = req.offer.provenance?.usd.amount ?? req.offer.priceUsd ?? req.offer.price;
  const targetMarket = req.market || req.offer.provenance?.market || "AR";
  const provider = flightProviderById(req.offer.provider);

  // Si el proveedor no tiene capacidad de verificación declarada
  if (!provider?.capabilities.verifyPrice && !customSearcher) {
    return {
      status: "unverifiable",
      offer: null,
      previousUsd,
      currentUsd: null,
      deltaUsd: null,
      verifiedAt: now,
      against: null,
      reason: "no-verify-capability",
    };
  }

  const searchParams = buildVerifySearchParams(req.offer, req.pax, targetMarket, req.requestId);
  if (!searchParams) {
    return {
      status: "gone",
      offer: null,
      previousUsd,
      currentUsd: null,
      deltaUsd: null,
      verifiedAt: now,
      against: null,
      reason: "provider-error",
    };
  }

  let candidates: FlightResult[];
  try {
    if (customSearcher) {
      candidates = await customSearcher(searchParams);
    } else if (provider) {
      candidates = await provider.search(searchParams);
    } else {
      candidates = [];
    }
  } catch (err) {
    return {
      status: "unverifiable",
      offer: null,
      previousUsd,
      currentUsd: null,
      deltaUsd: null,
      verifiedAt: now,
      against: null,
      reason: "provider-error",
    };
  }

  const matched = matchFlight(req.offer, candidates);
  if (!matched) {
    return {
      status: "gone",
      offer: null,
      previousUsd,
      currentUsd: null,
      deltaUsd: null,
      verifiedAt: now,
      against: null,
    };
  }

  const currentUsd = matched.provenance?.usd.amount ?? matched.priceUsd ?? matched.price;
  const deltaUsd = Math.round((currentUsd - previousUsd) * 100) / 100;
  const status = Math.abs(deltaUsd) < 0.01 ? "confirmed" : "changed";

  const againstPos = matched.provenance?.pos ?? {
    granularity: "country" as const,
    country: targetMarket,
    derived: false,
    requestedMarket: targetMarket,
  };

  const baseProv = matched.provenance ?? {
    provider: matched.provider,
    market: targetMarket,
    pos: againstPos,
    currency: matched.currency,
    fetchedAt: now,
    kind: (matched.bookable ? "sellable" : "reference") as "sellable" | "reference",
    priceType: "verified" as const,
    confidence: (matched.bookable ? "confirmed" : "estimated") as "confirmed" | "estimated",
    usd: {
      amount: currentUsd,
      rate: 1,
      asOf: now,
      stale: false,
    },
    warnings: [],
  };

  const verifiedOffer: FlightResult = {
    ...matched,
    provenance: {
      ...baseProv,
      priceType: "verified",
      verification: {
        status,
        at: now,
        against: {
          provider: req.offer.provider,
          market: targetMarket,
          pos: againstPos,
        },
        previousUsd,
        deltaUsd,
      },
    },
  };

  return {
    status,
    offer: verifiedOffer,
    previousUsd,
    currentUsd,
    deltaUsd,
    verifiedAt: now,
    against: {
      provider: req.offer.provider,
      market: targetMarket,
      pos: againstPos,
    },
  };
}
