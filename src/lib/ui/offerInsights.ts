/**
 * Presentación de las cuatro consultas sobre UNA oferta (F7-UI):
 * verificación, comparación de mercados, comparación de estructuras y contexto
 * histórico del precio.
 *
 * PURO: recibe el resultado del motor y devuelve qué texto y qué clase pintar.
 * Vive acá y no en el componente para que las reglas de presentación —que son
 * las que evitan que un precio de referencia se lea como vendible— tengan test.
 */

import type { CompareMarketsResult, MarketQuote } from "@/lib/flights/compareMarkets";
import type { StructureRisk, TripStructure } from "@/lib/flights/tripStructure";
import type { VerifyOutcome } from "@/lib/flights/verify";
import type { PriceContext } from "@/lib/flights/priceIntelligence";
import { usd, usdSigned } from "./money";

/** Estado de una consulta contra la red. Mismo patrón que `bookings` en FlightResults. */
export type AsyncState<T> =
  | { state: "loading" }
  | { state: "done"; data: T }
  | { state: "error"; error: string };

/** Tono de un aviso, mapeado a las clases que ya existen en el workspace. */
export type NoteTone = "ok" | "info" | "warn" | "high";

/** Clase CSS de un aviso según su tono. Reusa lo que ya está, no inventa. */
export function toneClass(tone: NoteTone): string {
  switch (tone) {
    case "high":
      return "qb-alert";
    case "warn":
      return "tb-callout is-warn";
    default:
      return "ws-info";
  }
}

/** Severidad de un riesgo → tono de aviso. */
export function riskTone(severity: StructureRisk["severity"]): NoteTone {
  return severity === "high" ? "high" : severity === "warn" ? "warn" : "info";
}

/**
 * Cómo se lee una verificación. El precio de la fila NO se toca: esto es lo que
 * se le muestra al vendedor para que decida él.
 */
export function verifyLabel(o: VerifyOutcome): { text: string; tone: NoteTone } {
  switch (o.status) {
    case "confirmed":
      return { text: "Sigue vendible · sin cambios", tone: "ok" };
    case "changed": {
      const delta = o.deltaUsd ?? 0;
      const dir = delta > 0 ? "Subió" : "Bajó";
      return {
        text: `${dir}: ${usd(o.previousUsd)} → ${usd(o.currentUsd ?? 0)} (${usdSigned(delta)})`,
        tone: "warn",
      };
    }
    case "gone":
      return { text: "Ya no está disponible al precio buscado.", tone: "high" };
    default:
      return {
        text: "No se pudo verificar con este proveedor: el precio es de referencia.",
        tone: "warn",
      };
  }
}

/** Una fila de la tabla de mercados, ya lista para pintar. */
export interface MarketRow {
  market: string;
  /** Precio, o el guion largo cuando no se pudo verificar (nunca un número inventado). */
  priceText: string;
  deltaText: string;
  sellable: boolean;
  /** true si es el mejor vendible (el único que se puede destacar). */
  best: boolean;
  warning: string | null;
}

/** Filas de la tabla de mercados. Un `reference` NUNCA muestra precio. */
export function marketRows(r: CompareMarketsResult): MarketRow[] {
  const bestMarket = r.bestSellable?.market ?? null;
  return r.quotes.map((q: MarketQuote) => ({
    market: q.market,
    priceText: q.kind === "sellable" && q.priceUsd !== null ? usd(q.priceUsd) : "—",
    deltaText: q.kind === "sellable" && q.deltaUsd !== null ? usdSigned(q.deltaUsd) : "",
    sellable: q.kind === "sellable",
    best: q.market === bestMarket,
    warning: q.warnings[0] ?? null,
  }));
}

/**
 * El resumen de la comparación de mercados. Que ningún mercado mejore es el caso
 * NORMAL, no un error: se dice con todas las letras para que no parezca una falla.
 */
export function marketsSummary(r: CompareMarketsResult): string {
  if (r.bestSellable) {
    const saving = Math.abs(r.bestSellable.deltaUsd ?? 0);
    return `${r.bestSellable.market} sale ${usd(saving)} menos, verificado.`;
  }
  return r.quotes.length === 0
    ? "No se probó ningún otro mercado."
    : "Ningún otro mercado mejora este precio.";
}

/** Resumen de la comparación de estructuras. Sin combinación NO es un error. */
export function structuresSummary(structures: readonly TripStructure[]): string {
  const combo = structures.find((s) => s.kind === "one-way-combo");
  if (!combo) return "No conviene comprarlo por separado: el ida y vuelta está mejor.";
  const saving = Math.abs(combo.savingUsd ?? 0);
  return combo.sellable
    ? `Por separado ahorra ${usd(saving)}, pero son ${combo.conditions.tickets} tickets.`
    : `Por separado ahorraría ${usd(saving)}, pero hay un tramo sin verificar: no es vendible.`;
}

/**
 * ¿Agregar esta estructura necesita que el vendedor acuse los riesgos?
 * Espeja la guarda del reducer (`ADD_ITEM` con `ackRisks`) — si acá dijera que no
 * y el reducer que sí, el ítem se descartaría en silencio.
 */
export function needsRiskAck(s: TripStructure | undefined): boolean {
  if (!s) return false;
  return !s.sellable || s.risks.some((r) => r.severity === "high");
}

/** Texto del equipaje combinado, en los términos del vendedor. */
export function bagsLabel(s: TripStructure): string {
  const { carryOn, checked } = s.conditions.bags;
  const parts: string[] = [];
  parts.push(carryOn ? "carry-on" : "sin carry-on");
  parts.push(checked ? `${checked} despachada${checked > 1 ? "s" : ""}` : "sin valija despachada");
  return parts.join(" · ");
}

/**
 * Cómo se lee el contexto histórico de un precio (F7).
 *
 * Dos reglas que hacen a la honestidad de lo que se muestra:
 *
 *   1. El percentil NUNCA va solo: siempre con su tamaño de muestra. "Percentil 20"
 *      sobre 9 observaciones y sobre 900 se leen igual si no se dice cuántas son,
 *      y no significan lo mismo.
 *   2. Sin muestra suficiente se dice CUÁNTAS hay, no se estima. Un vendedor que
 *      ve "hacen falta más datos (5 de 8)" entiende el estado; uno que ve un
 *      vacío cree que algo se rompió.
 */
export function priceContextLabel(c: PriceContext, minPoints = 8): { text: string; tone: NoteTone } {
  if (c.source === "none" || c.percentile === null) {
    if (c.reason === "sample-too-small") {
      return {
        text: `Todavía no hay historia suficiente de esta ruta: ${c.sampleSize} de ${minPoints} observaciones.`,
        tone: "info",
      };
    }
    return { text: "Sin historia previa de esta ruta todavía.", tone: "info" };
  }

  const pct = Math.round(c.percentile * 100);
  const posicion = pct <= 25 ? "barato" : pct >= 75 ? "caro" : "en la mitad";
  // El tono sigue a la conveniencia para el cliente: barato es buena noticia.
  const tone: NoteTone = pct <= 25 ? "ok" : pct >= 75 ? "warn" : "info";
  return {
    text: `Está ${posicion}: percentil ${pct} sobre ${c.sampleSize} observaciones de los últimos ${c.lookbackDays} días.`,
    tone,
  };
}

/** La mediana histórica, para mostrar contra qué se compara. "—" sin muestra. */
export function medianLabel(c: PriceContext): string {
  return c.medianUsd === null ? "—" : usd(c.medianUsd);
}

/** Rango histórico observado. Vacío sin muestra. */
export function rangeLabel(c: PriceContext): string {
  if (c.minUsd === null || c.maxUsd === null) return "";
  return `${usd(c.minUsd)} – ${usd(c.maxUsd)}`;
}

/** La tendencia, en los términos del vendedor. Vacío si no se puede afirmar. */
export function trendLabel(c: PriceContext): string {
  switch (c.trend) {
    case "up":
      return "La ruta viene subiendo";
    case "down":
      return "La ruta viene bajando";
    case "flat":
      return "La ruta viene estable";
    default:
      return "";
  }
}

/**
 * De dónde sale el dato, para que nunca se confunda una medición con una
 * predicción. Es la etiqueta que separa "lo vimos" de "alguien lo estima".
 */
export function sourceLabel(c: PriceContext): string {
  if (c.source === "none") return "";
  return c.kind === "dato" ? "medido" : "estimado por un tercero";
}

// ── Las mismas respuestas, en una frase para el hilo del copiloto ───────────
// El copiloto cuenta el resultado con las MISMAS reglas que la fila (un mercado
// sin verificar no lleva número): por eso se arman acá y no en el chat.

export function priceContextAnswer(c: PriceContext): string {
  const { text } = priceContextLabel(c);
  if (c.source === "none") return text;
  const parts = [`mediana ${medianLabel(c)}`, rangeLabel(c) && `rango ${rangeLabel(c)}`, trendLabel(c), sourceLabel(c)];
  return `${text} (${parts.filter(Boolean).join(" · ")})`;
}

export function verifyAnswer(o: VerifyOutcome): string {
  const { text } = verifyLabel(o);
  return o.status === "changed" ? `${text}. El precio de la fila no cambió: decidí vos si tomás el nuevo.` : text;
}

export function marketsAnswer(r: CompareMarketsResult): string {
  const sellable = marketRows(r)
    .filter((m) => m.sellable)
    .map((m) => `${m.market} ${m.priceText}`);
  return sellable.length ? `${marketsSummary(r)} Verificados: ${sellable.join(", ")}.` : marketsSummary(r);
}

export function structuresAnswer(structures: readonly TripStructure[]): string {
  const hasCombo = structures.some((s) => s.kind === "one-way-combo");
  return hasCombo
    ? `${structuresSummary(structures)} Los riesgos y el botón para agregarla están en la fila del vuelo.`
    : structuresSummary(structures);
}
