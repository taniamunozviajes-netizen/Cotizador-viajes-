/**
 * Cálculo y configuración del markup (comisión de la agencia) sobre una tarifa
 * neta. Es compartido por HOTELES y VUELOS (antes vivía en lib/hotels/markup.ts).
 *
 * - Hay un default a nivel app por dominio: hoteles (MARKUP_DEFAULT_PERCENT) y
 *   vuelos (MARKUP_FLIGHTS_PERCENT).
 * - Se puede sobreescribir por búsqueda puntual (override desde la UI).
 *
 * Las funciones de cálculo (applyMarkup / breakdownFromNetGross) son puras y no
 * dependen de configuración: reciben el porcentaje por parámetro.
 */

import { agencyConfig } from "@/lib/config";

/**
 * Resuelve el porcentaje de markup de HOTELES: usa el override si es un número
 * válido (>= 0), si no el default de la agencia.
 */
export function resolveMarkupPercent(override?: number | null): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
    return override;
  }
  return agencyConfig().defaultMarkupPercent;
}

/**
 * Resuelve el porcentaje de markup de VUELOS: usa el override si es válido
 * (>= 0), si no el default de vuelos de la agencia (MARKUP_FLIGHTS_PERCENT).
 */
export function resolveFlightMarkupPercent(override?: number | null): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
    return override;
  }
  return agencyConfig().defaultFlightMarkupPercent;
}

export interface PriceBreakdown {
  /** Costo neto (lo que paga la agencia al proveedor). */
  net: number;
  /** Precio final al cliente (neto + markup). */
  gross: number;
  /** Ganancia de la agencia (gross - net). */
  markup: number;
  /** Porcentaje de markup aplicado. */
  markupPercent: number;
  currency: string;
}

/**
 * Calcula el desglose de precio a partir de la tarifa neta y el porcentaje de
 * markup. Redondea a 2 decimales.
 */
export function applyMarkup(
  net: number,
  markupPercent: number,
  currency: string,
): PriceBreakdown {
  const markup = round2((net * markupPercent) / 100);
  const gross = round2(net + markup);
  return { net: round2(net), gross, markup, markupPercent, currency };
}

/**
 * Calcula el desglose de precio aplicando un monto fijo de markup (ej. +250 USD
 * sobre el neto de OLA Mayorista). Deriva el porcentaje efectivo para auditoría.
 */
export function applyFixedMarkup(
  net: number,
  fixedMarkup: number,
  currency: string,
): PriceBreakdown {
  const cleanNet = round2(net);
  const markup = round2(Math.max(0, fixedMarkup));
  const gross = round2(cleanNet + markup);
  const markupPercent = cleanNet > 0 ? round2((markup / cleanNet) * 100) : 0;
  return { net: cleanNet, gross, markup, markupPercent, currency };
}

/**
 * Construye el desglose cuando el proveedor YA devuelve net y gross.
 * Deriva el markup y el porcentaje efectivo de esos valores.
 */
export function breakdownFromNetGross(
  net: number,
  gross: number,
  currency: string,
): PriceBreakdown {
  const markup = round2(gross - net);
  const markupPercent = net > 0 ? round2((markup / net) * 100) : 0;
  return { net: round2(net), gross: round2(gross), markup, markupPercent, currency };
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
