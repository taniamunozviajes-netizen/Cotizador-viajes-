/**
 * Link a ITA Matrix con la MISMA búsqueda (origen, destino, fechas, adultos,
 * cabina, escalas), para comparar a mano contra la web. Sin dependencias: lo usa
 * el cliente.
 *
 * Formato verificado contra matrix.itasoftware.com el 2026-10-04:
 * `/flights?search=<base64 del JSON>`. El punto de venta (Sales City) y la moneda
 * NO viajan en el link (no se pudo confirmar su clave): se muestran al lado para
 * que el vendedor los elija en la web.
 */

export interface ItaLinkParams {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string | null;
  adults: number;
  cabinClass?: string | null;
  /** null/undefined = cualquier cantidad de escalas. */
  maxStops?: number | null;
}

const CABIN: Record<string, string> = {
  economy: "COACH",
  premium_economy: "PREMIUM-COACH",
  business: "BUSINESS",
  first: "FIRST",
};

function toBase64(text: string): string {
  // btoa en el navegador; Buffer en el server/tests. El JSON es ASCII.
  if (typeof btoa === "function") return btoa(text);
  return Buffer.from(text, "utf8").toString("base64");
}

function dateBlock(prefix: "departure" | "return", date: string) {
  return {
    [`${prefix}Date`]: date,
    [`${prefix}DateType`]: "depart",
    [`${prefix}DateModifier`]: "0",
    [`${prefix}DatePreferredTimes`]: [],
  };
}

/** JSON de búsqueda que entiende la web de ITA Matrix. */
export function itaMatrixSearch(p: ItaLinkParams): Record<string, unknown> {
  const roundTrip = Boolean(p.returnDate);
  return {
    type: roundTrip ? "round-trip" : "one-way",
    slices: [
      {
        origin: [p.origin.trim().toUpperCase()],
        dest: [p.destination.trim().toUpperCase()],
        dates: {
          searchDateType: "specific",
          ...dateBlock("departure", p.departureDate),
          ...(roundTrip ? dateBlock("return", p.returnDate as string) : {}),
        },
      },
    ],
    options: {
      cabin: CABIN[(p.cabinClass ?? "economy").toLowerCase()] ?? "COACH",
      stops: p.maxStops == null ? "-1" : String(Math.max(0, Math.min(2, p.maxStops))),
      extraStops: "1",
      allowAirportChanges: "true",
      showOnlyAvailable: "true",
    },
    pax: { adults: String(Math.max(1, p.adults)) },
  };
}

export function itaMatrixUrl(p: ItaLinkParams): string {
  const encoded = encodeURIComponent(toBase64(JSON.stringify(itaMatrixSearch(p))));
  return `https://matrix.itasoftware.com/flights?search=${encoded}`;
}
