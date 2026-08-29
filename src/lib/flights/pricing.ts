/**
 * Pricing de vuelos: aplica el markup de la agencia a los resultados de un
 * proveedor.
 *
 * Regla de negocio:
 *  - Fuentes RESERVABLES (Ignav): el precio crudo del proveedor es el NETO; se
 *    le aplica el markup y `price` pasa a ser el precio de VENTA (gross).
 *  - Fuentes de REFERENCIA (itamx/Apify = Google Flights): NO se marcan up. Su
 *    precio es el precio de mercado que la agencia quiere igualar/comparar, así
 *    que `price` queda tal cual y el breakdown lleva markup 0.
 *
 * Función pura: recibe el porcentaje por parámetro (testeable sin config).
 */

import { applyMarkup } from "@/lib/pricing/markup";
import type { FlightResult } from "./types";

/**
 * Devuelve una copia de `results` con `priceBreakdown` calculado y `price`
 * ajustado según `bookable`. No muta la lista original.
 */
export function applyFlightPricing(
  results: FlightResult[],
  bookable: boolean,
  markupPercent: number,
): FlightResult[] {
  return results.map((r) => {
    // El `price` que llega del mapper del proveedor es el NETO/crudo.
    const net = r.price;
    if (!bookable) {
      // Referencia: sin markup. net == gross.
      return {
        ...r,
        priceBreakdown: {
          net,
          gross: net,
          markup: 0,
          markupPercent: 0,
          currency: r.currency,
        },
      };
    }
    const breakdown = applyMarkup(net, markupPercent, r.currency);
    return { ...r, price: breakdown.gross, priceBreakdown: breakdown };
  });
}
