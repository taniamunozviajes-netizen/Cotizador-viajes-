/**
 * Autonomía del copiloto: cuánto hace SOLO y cuánto pregunta antes. PURO.
 *
 * La regla de producto original ("lo que gasta nunca se dispara solo") pasa a ser
 * una decisión del vendedor: tres niveles, y cada uno habilita un conjunto cerrado
 * de comportamientos automáticos. Lo gratis (histórico propio, explicar lo que ya
 * está en pantalla) se suelta primero; lo que pega contra un proveedor, último.
 */

import type { FlightResult } from "@/lib/flights/types";

export type AutonomyLevel = "manual" | "assisted" | "auto";

export const AUTONOMY_KEY = "cotizador.copilot.autonomy";
export const DEFAULT_AUTONOMY: AutonomyLevel = "assisted";

export const AUTONOMY_LEVELS: ReadonlyArray<{ id: AutonomyLevel; label: string; hint: string }> = [
  { id: "manual", label: "Manual", hint: "Solo responde cuando le preguntás. Nada corre solo." },
  {
    id: "assisted",
    label: "Asistido",
    hint: "Analiza solo lo que ya está en pantalla (gratis): recomienda al terminar una búsqueda y contextualiza el precio de la oferta que abrís. Lo que gasta, lo propone.",
  },
  {
    id: "auto",
    label: "Automático",
    hint: "Además busca apenas entiende el pedido y verifica el precio de la oferta que abrís (usa búsquedas pagas).",
  },
];

export interface AutonomyPolicy {
  /** Al abrir una oferta: "¿es buen precio?" contra el histórico propio (gratis). */
  autoPriceContext: boolean;
  /** Al terminar una búsqueda o comparación: recomendar sin que se lo pidan (solo IA). */
  autoRecommend: boolean;
  /** Buscar apenas el pedido está completo, sin esperar "Aplicar" (gasta). */
  autoSearch: boolean;
  /** Al abrir una oferta reservable: verificar que el precio siga vigente (gasta). */
  autoVerify: boolean;
}

export function policyFor(level: AutonomyLevel): AutonomyPolicy {
  return {
    autoPriceContext: level !== "manual",
    autoRecommend: level !== "manual",
    autoSearch: level === "auto",
    autoVerify: level === "auto",
  };
}

/** Lee el nivel persistido sin confiar en él (dato viejo o roto → default). */
export function parseAutonomy(raw: unknown): AutonomyLevel {
  return raw === "manual" || raw === "assisted" || raw === "auto" ? raw : DEFAULT_AUTONOMY;
}

/** Las cuatro preguntas que se le pueden hacer a UNA oferta. */
export type OfferQuestionKind = "price-context" | "verify" | "markets" | "structures";

export interface OfferQuestion {
  kind: OfferQuestionKind;
  label: string;
  /** Qué cuesta contestarla (se muestra como tooltip). */
  cost: string;
  /** Motivo por el que no aplica a esta oferta, o null si se puede preguntar. */
  unavailable: string | null;
}

export function offerQuestions(f: FlightResult): OfferQuestion[] {
  const refOnly = !f.bookable;
  return [
    {
      kind: "price-context",
      label: "¿Es buen precio?",
      cost: "Gratis: compara contra lo que vimos antes en esta ruta",
      unavailable: null,
    },
    {
      kind: "verify",
      label: "¿Sigue este precio?",
      cost: "1 búsqueda",
      unavailable: refOnly ? "Solo se puede verificar una tarifa reservable" : null,
    },
    {
      kind: "markets",
      label: "Ver en otros mercados",
      cost: "1 búsqueda por mercado",
      unavailable: refOnly ? "Solo se puede comparar una tarifa reservable" : null,
    },
    {
      kind: "structures",
      label: "¿Conviene por separado?",
      cost: "2 búsquedas (una por tramo)",
      unavailable: f.inbound ? null : "Solo aplica a un ida y vuelta",
    },
  ];
}

/** Cómo se nombra una oferta en el hilo: "AR 1551 · COR→MAD · US$ 513". */
export function offerTag(f: FlightResult): string {
  const segs = f.outbound?.segments ?? [];
  const first = segs[0];
  const last = segs[segs.length - 1];
  const flightNo = first ? `${first.carrier} ${first.flightNumber ?? ""}`.trim() : "";
  const route = first && last ? `${first.from}→${last.to}` : "";
  const price = `US$ ${Math.round(f.priceUsd ?? f.price).toLocaleString("es-AR")}`;
  return [flightNo, route, price].filter(Boolean).join(" · ");
}
