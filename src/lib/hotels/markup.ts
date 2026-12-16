/**
 * Markup de hoteles — re-export del módulo compartido `lib/pricing/markup`.
 *
 * El cálculo de markup ahora es común a hoteles y vuelos, así que la
 * implementación vive en `@/lib/pricing/markup`. Este archivo se mantiene por
 * compatibilidad con los imports existentes (`./markup` desde hotels/*).
 */

export {
  resolveMarkupPercent,
  resolveFlightMarkupPercent,
  applyMarkup,
  applyFixedMarkup,
  breakdownFromNetGross,
  type PriceBreakdown,
} from "@/lib/pricing/markup";
