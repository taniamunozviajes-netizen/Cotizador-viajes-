/**
 * airportGeo — diccionario determinista IATA → { ciudad, país } (Fase 1).
 *
 * El research trabaja con IATAs de aeropuerto, pero la búsqueda de hoteles necesita
 * NOMBRE de ciudad + código de país ISO-2. Este mapa chico y explícito resuelve los
 * destinos comunes de la agencia (Europa + Américas). Un IATA desconocido devuelve
 * `null` → el campeón queda solo-vuelo (no se inventa un hotel).
 *
 * NO pretende ser exhaustivo: es un fallback determinista. Ampliar acá cuando
 * aparezcan destinos nuevos recurrentes.
 */

export interface AirportGeo {
  /** Nombre de ciudad para buscar hoteles (como lo espera LiteAPI /data/hotels). */
  city: string;
  /** País ISO-2. */
  countryCode: string;
}

const GEO: Record<string, AirportGeo> = {
  // --- España ---
  MAD: { city: "Madrid", countryCode: "ES" },
  BCN: { city: "Barcelona", countryCode: "ES" },
  AGP: { city: "Malaga", countryCode: "ES" },
  PMI: { city: "Palma de Mallorca", countryCode: "ES" },
  // --- Italia ---
  FCO: { city: "Rome", countryCode: "IT" },
  CIA: { city: "Rome", countryCode: "IT" },
  MXP: { city: "Milan", countryCode: "IT" },
  LIN: { city: "Milan", countryCode: "IT" },
  VCE: { city: "Venice", countryCode: "IT" },
  NAP: { city: "Naples", countryCode: "IT" },
  // --- Francia ---
  CDG: { city: "Paris", countryCode: "FR" },
  ORY: { city: "Paris", countryCode: "FR" },
  NCE: { city: "Nice", countryCode: "FR" },
  // --- Reino Unido ---
  LHR: { city: "London", countryCode: "GB" },
  LGW: { city: "London", countryCode: "GB" },
  STN: { city: "London", countryCode: "GB" },
  // --- Alemania ---
  BER: { city: "Berlin", countryCode: "DE" },
  MUC: { city: "Munich", countryCode: "DE" },
  FRA: { city: "Frankfurt", countryCode: "DE" },
  // --- Portugal ---
  LIS: { city: "Lisbon", countryCode: "PT" },
  OPO: { city: "Porto", countryCode: "PT" },
  // --- Países Bajos / otros EU ---
  AMS: { city: "Amsterdam", countryCode: "NL" },
  BRU: { city: "Brussels", countryCode: "BE" },
  ZRH: { city: "Zurich", countryCode: "CH" },
  VIE: { city: "Vienna", countryCode: "AT" },
  PRG: { city: "Prague", countryCode: "CZ" },
  ATH: { city: "Athens", countryCode: "GR" },
  // --- Estados Unidos ---
  JFK: { city: "New York", countryCode: "US" },
  EWR: { city: "New York", countryCode: "US" },
  LGA: { city: "New York", countryCode: "US" },
  MIA: { city: "Miami", countryCode: "US" },
  FLL: { city: "Fort Lauderdale", countryCode: "US" },
  LAX: { city: "Los Angeles", countryCode: "US" },
  MCO: { city: "Orlando", countryCode: "US" },
  // --- Brasil ---
  GRU: { city: "Sao Paulo", countryCode: "BR" },
  GIG: { city: "Rio de Janeiro", countryCode: "BR" },
  // --- Resto de Américas / hubs regionales ---
  EZE: { city: "Buenos Aires", countryCode: "AR" },
  AEP: { city: "Buenos Aires", countryCode: "AR" },
  SCL: { city: "Santiago", countryCode: "CL" },
  LIM: { city: "Lima", countryCode: "PE" },
  BOG: { city: "Bogota", countryCode: "CO" },
  MEX: { city: "Mexico City", countryCode: "MX" },
  CUN: { city: "Cancun", countryCode: "MX" },
  PUJ: { city: "Punta Cana", countryCode: "DO" },
  MVD: { city: "Montevideo", countryCode: "UY" },
};

/** Ciudad + país de un IATA, o `null` si no está en el diccionario. */
export function airportGeo(iata: string | undefined | null): AirportGeo | null {
  if (!iata) return null;
  return GEO[iata.trim().toUpperCase()] ?? null;
}
