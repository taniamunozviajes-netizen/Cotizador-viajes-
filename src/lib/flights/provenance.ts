import type { BaggageAllowance } from "./types";

export type ProvenanceWarning =
  | { code: "fx-stale"; asOf: string }
  | { code: "market-currency-coupled"; note: string }
  | { code: "pos-unmapped"; market: string }
  | { code: "pos-override-active"; configured: string }
  | { code: "alt-market-unverified"; market: string }
  | { code: "composed-price"; parts: number }
  | { code: "hidden-city" };

/** El POS (Punto de Venta) NO es necesariamente el país. */
export interface PointOfSale {
  granularity: "country" | "city" | "none";
  country?: string;
  salesCity?: string;
  derived: boolean;
  requestedMarket: string;
}

/**
 * De dónde salió un precio y qué se puede afirmar de él (Fase F1).
 */
export interface PriceProvenance {
  // ── ORIGEN ──
  provider: string;
  market: string;
  pos: PointOfSale;
  currency: string;
  fetchedAt: string;
  requestId?: string;

  // ── NATURALEZA DEL PRECIO ──
  kind: "sellable" | "reference";
  priceType: "search" | "calendar-estimate" | "matrix-cell" | "verified" | "composed";
  confidence: "estimated" | "confirmed";

  // ── NORMALIZACIÓN USD ──
  usd: {
    amount: number | null;
    rate: number | null;
    asOf: string | null;
    stale: boolean;
    normalizedFrom?: string;
  };

  // ── VERIFICACIÓN ──
  verification?: {
    status: "confirmed" | "changed" | "gone" | "unverifiable";
    at: string;
    against: { provider: string; market: string; pos: PointOfSale };
    previousUsd: number | null;
    deltaUsd: number | null;
  };

  // ── DISPONIBILIDAD Y CONDICIONES ──
  availability?: {
    seatsLeft?: number | null;
    lastTicketing?: string | null;
  };
  conditions?: {
    bags?: BaggageAllowance;
    refundable?: boolean | null;
    changeable?: boolean | null;
    requiresSelfTransfer?: boolean;
    residencyRestricted?: boolean | null;
  };

  // ── ADVERTENCIAS ──
  warnings: ProvenanceWarning[];
}

export interface CreateProvenanceInput {
  provider: string;
  market?: string;
  pos?: Partial<PointOfSale>;
  currency: string;
  kind?: "sellable" | "reference";
  priceType?: PriceProvenance["priceType"];
  confidence?: "estimated" | "confirmed";
  usd?: Partial<PriceProvenance["usd"]>;
  requestId?: string;
  warnings?: ProvenanceWarning[];
  fetchedAt?: string;
}

export function createProvenance(input: CreateProvenanceInput): PriceProvenance {
  const requestedMarket = input.market ?? "AR";
  const pos: PointOfSale = {
    granularity: input.pos?.granularity ?? "country",
    country: input.pos?.country ?? requestedMarket,
    salesCity: input.pos?.salesCity,
    derived: input.pos?.derived ?? false,
    requestedMarket,
  };

  return {
    provider: input.provider,
    market: requestedMarket,
    pos,
    currency: input.currency,
    fetchedAt: input.fetchedAt ?? new Date().toISOString(),
    requestId: input.requestId,
    kind: input.kind ?? "reference",
    priceType: input.priceType ?? "search",
    confidence: input.confidence ?? (input.kind === "sellable" ? "confirmed" : "estimated"),
    usd: {
      amount: input.usd?.amount ?? null,
      rate: input.usd?.rate ?? null,
      asOf: input.usd?.asOf ?? null,
      stale: input.usd?.stale ?? false,
      normalizedFrom: input.usd?.normalizedFrom,
    },
    warnings: input.warnings ?? [],
  };
}
