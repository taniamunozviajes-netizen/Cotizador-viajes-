/**
 * TripStructure (Fase F6) — las distintas FORMAS de armar el mismo viaje.
 *
 * El mismo "EZE→MAD, del 10 al 20" se puede vender de varias maneras: un ida y
 * vuelta, dos one-way de aerolíneas distintas, el mismo RT comprado en otro
 * mercado. Cuestan distinto y RIESGAN distinto. Hasta acá el sistema solo sabía
 * comparar precios; esto le da con qué comparar formas.
 *
 * Dos reglas que no se negocian, porque son las que evitan un problema real con
 * un cliente:
 *
 *   1. Las condiciones combinadas son LO PEOR DE CADA TRAMO, nunca el promedio.
 *      Si la ida lleva valija y la vuelta no, la estructura NO lleva valija. Un
 *      promedio ("1 de 2 tramos") le mentiría al vendedor.
 *   2. Todos los tramos verificados, o la estructura no es vendible. Una
 *      combinación donde un tramo no se pudo confirmar no se vende: se muestra
 *      con su riesgo a la vista.
 *
 * Los riesgos NO se resuelven en código, se MUESTRAN. Dos tickets separados es
 * una decisión operativa del vendedor, no algo que el motor deba esconder.
 */

import { productKey } from "./identity";
import type { BaggageAllowance, FlightResult } from "./types";

export type TripStructureKind =
  /** Un solo ticket ida y vuelta. La forma de referencia. */
  | "round-trip"
  /** Dos one-way independientes, posiblemente de aerolíneas distintas. */
  | "one-way-combo"
  /** El mismo itinerario comprado desde otro punto de venta (F5). */
  | "alt-market"
  /** Multi-city / open-jaw nativo (F9, todavía no se produce). */
  | "multi-city"
  /** Ciudad oculta (F8b, detrás de flag). Nunca se fusiona con las normales. */
  | "hidden-city";

/** Un riesgo concreto de una estructura. Se muestra siempre, nunca se colapsa. */
export interface StructureRisk {
  code:
    | "separate-tickets"
    | "no-protection-on-delay"
    | "baggage-recheck"
    | "unverified-leg"
    | "mixed-carriers"
    | "self-transfer"
    | "alt-market-payment"
    | "hidden-city";
  /** En castellano, para el vendedor. Sin jerga. */
  message: string;
  severity: "info" | "warn" | "high";
}

/** Un tramo de la estructura, con su propia oferta y su estado de verificación. */
export interface StructureLeg {
  /** "outbound" | "inbound", o el índice del tramo en multi-city. */
  role: string;
  offer: FlightResult;
  /** ¿Se verificó este tramo contra el proveedor? */
  verified: boolean;
  priceUsd: number;
}

export interface TripStructure {
  id: string;
  kind: TripStructureKind;
  legs: StructureLeg[];
  /** Suma de los tramos, en USD. */
  totalUsd: number;
  /** Condiciones combinadas: lo PEOR de cada tramo. */
  conditions: {
    bags: BaggageAllowance;
    /** Algún tramo pide autoconexión. */
    selfTransfer: boolean;
    /** Cantidad de tickets separados (1 = un solo ticket). */
    tickets: number;
    /** Carriers involucrados, sin repetir. */
    carriers: string[];
  };
  risks: StructureRisk[];
  /**
   * Vendible solo si TODOS los tramos están verificados. Una estructura no
   * vendible se puede mostrar (con sus riesgos), pero no se cotiza.
   */
  sellable: boolean;
  /**
   * Ahorro contra la estructura de referencia (el round-trip), en USD. Negativo =
   * más barata. null si no hay referencia con qué comparar.
   */
  savingUsd: number | null;
}

/** Precio USD de una oferta, con los fallbacks del dominio. */
function usdOf(offer: FlightResult): number {
  return offer.provenance?.usd.amount ?? offer.priceUsd ?? offer.price;
}

/** Carrier principal de una oferta (el del primer segmento de ida). */
function carrierOf(offer: FlightResult): string {
  return offer.outbound.segments[0]?.carrier || offer.outbound.carrier || "";
}

/**
 * Combina el equipaje de varios tramos tomando el MÍNIMO. Si un tramo no informa
 * equipaje, no se asume que lleva: `undefined` se trata como 0, porque decirle al
 * vendedor "lleva valija" cuando no se sabe es peor que decirle "no sabemos".
 */
export function worstBags(legs: readonly FlightResult[]): BaggageAllowance {
  let carryOn: number | null = null;
  let checked: number | null = null;
  for (const l of legs) {
    const c = l.bags?.carryOn ?? 0;
    const h = l.bags?.checked ?? 0;
    carryOn = carryOn === null ? c : Math.min(carryOn, c);
    checked = checked === null ? h : Math.min(checked, h);
  }
  return { carryOn: carryOn ?? 0, checked: checked ?? 0 };
}

/**
 * Riesgos de una estructura, derivados de sus tramos. Deterministas: mismos
 * tramos ⇒ mismos riesgos, en el mismo orden.
 */
export function risksOf(kind: TripStructureKind, legs: readonly StructureLeg[]): StructureRisk[] {
  const risks: StructureRisk[] = [];
  const offers = legs.map((l) => l.offer);
  const carriers = Array.from(new Set(offers.map(carrierOf).filter(Boolean)));

  if (kind === "one-way-combo") {
    risks.push({
      code: "separate-tickets",
      message:
        "Son dos tickets separados: cada tramo se emite y se cambia por su cuenta.",
      severity: "high",
    });
    risks.push({
      code: "no-protection-on-delay",
      message:
        "Si se demora la ida, la aerolínea de la vuelta no reprograma ni cubre el tramo perdido.",
      severity: "high",
    });
    const bags = worstBags(offers);
    if (!bags.checked) {
      risks.push({
        code: "baggage-recheck",
        message: "Hay que retirar y volver a despachar el equipaje entre tramos.",
        severity: "warn",
      });
    }
    if (carriers.length > 1) {
      risks.push({
        code: "mixed-carriers",
        message: `Aerolíneas distintas por tramo (${carriers.join(", ")}): no hay acuerdo entre ellas.`,
        severity: "warn",
      });
    }
  }

  if (kind === "alt-market") {
    risks.push({
      code: "alt-market-payment",
      message:
        "Se compra desde otro punto de venta: puede haber diferencias de cobro o de moneda.",
      severity: "warn",
    });
  }

  if (kind === "hidden-city") {
    risks.push({
      code: "hidden-city",
      message:
        "Ciudad oculta: la aerolínea lo prohíbe en sus condiciones de transporte. No se puede despachar equipaje ni usar el tramo de vuelta.",
      severity: "high",
    });
  }

  if (offers.some((o) => o.requiresSelfTransfer)) {
    risks.push({
      code: "self-transfer",
      message: "Alguna conexión la gestiona el pasajero por su cuenta.",
      severity: "warn",
    });
  }

  // El que more importa: un tramo sin verificar hace no vendible a toda la estructura.
  const unverified = legs.filter((l) => !l.verified);
  if (unverified.length) {
    risks.push({
      code: "unverified-leg",
      message: `${unverified.length === 1 ? "Un tramo no se pudo verificar" : `${unverified.length} tramos no se pudieron verificar`}: el precio es de referencia, no vendible.`,
      severity: "high",
    });
  }

  return risks;
}

/**
 * Arma una `TripStructure` a partir de sus tramos. PURO.
 *
 * `referenceUsd` es el total de la estructura de referencia (normalmente el
 * round-trip) para calcular el ahorro. Sin referencia, `savingUsd` queda null —
 * un ahorro sin contra qué compararlo no significa nada.
 */
export function buildTripStructure(
  kind: TripStructureKind,
  legs: readonly StructureLeg[],
  referenceUsd?: number | null,
): TripStructure {
  const offers = legs.map((l) => l.offer);
  const totalUsd = Math.round(legs.reduce((sum, l) => sum + l.priceUsd, 0) * 100) / 100;
  const carriers = Array.from(new Set(offers.map(carrierOf).filter(Boolean)));
  // Un round-trip es UN ticket aunque tenga dos tramos; una combinación es uno por tramo.
  const tickets = kind === "one-way-combo" ? legs.length : 1;

  return {
    id: `${kind}:${offers.map((o) => productKey(o)).join("+")}`,
    kind,
    legs: [...legs],
    totalUsd,
    conditions: {
      bags: worstBags(offers),
      selfTransfer: offers.some((o) => Boolean(o.requiresSelfTransfer)),
      tickets,
      carriers,
    },
    risks: risksOf(kind, legs),
    sellable: legs.length > 0 && legs.every((l) => l.verified),
    savingUsd:
      typeof referenceUsd === "number"
        ? Math.round((totalUsd - referenceUsd) * 100) / 100
        : null,
  };
}

/**
 * Nivel de riesgo 0..1 de una estructura (0 = sin riesgo). Alimenta el criterio
 * `risk` del scoring: así una combinación riesgosa PIERDE de forma explicable en
 * vez de ganar solo por ser más barata.
 */
export function riskLevelOf(s: TripStructure): number {
  let level = 0;
  for (const r of s.risks) {
    level += r.severity === "high" ? 0.4 : r.severity === "warn" ? 0.2 : 0.05;
  }
  return Math.min(1, level);
}
