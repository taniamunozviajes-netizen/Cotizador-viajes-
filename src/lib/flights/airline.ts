/**
 * Catálogo y utilidades para aerolíneas (IATA, nombre comercial, logo).
 *
 * Normaliza nombres crudos o códigos IATA (ej. "AR" o "Aerolineas Argentinas")
 * para mostrar logos y nombres oficiales coherentes en todo el cotizador.
 */

export interface AirlineInfo {
  iata: string;
  name: string;
}

/** Diccionario de aerolíneas frecuentes (Argentina, Sudamérica, Norteamérica, Europa, etc.). */
export const AIRLINES: Record<string, AirlineInfo> = {
  AR: { iata: "AR", name: "Aerolíneas Argentinas" },
  FO: { iata: "FO", name: "Flybondi" },
  JA: { iata: "JA", name: "JetSMART" },
  WJ: { iata: "WJ", name: "JetSMART Argentina" },
  LA: { iata: "LA", name: "LATAM Airlines" },
  JJ: { iata: "JJ", name: "LATAM Brasil" },
  IB: { iata: "IB", name: "Iberia" },
  I2: { iata: "I2", name: "Iberia Express" },
  UX: { iata: "UX", name: "Air Europa" },
  AA: { iata: "AA", name: "American Airlines" },
  AV: { iata: "AV", name: "Avianca" },
  CM: { iata: "CM", name: "Copa Airlines" },
  G3: { iata: "G3", name: "GOL Linhas Aéreas" },
  AD: { iata: "AD", name: "Azul Linhas Aéreas" },
  H2: { iata: "H2", name: "Sky Airline" },
  OB: { iata: "OB", name: "Boliviana de Aviación" },
  AF: { iata: "AF", name: "Air France" },
  KL: { iata: "KL", name: "KLM" },
  LH: { iata: "LH", name: "Lufthansa" },
  LX: { iata: "LX", name: "SWISS" },
  BA: { iata: "BA", name: "British Airways" },
  AZ: { iata: "AZ", name: "ITA Airways" },
  TP: { iata: "TP", name: "TAP Air Portugal" },
  DL: { iata: "DL", name: "Delta Air Lines" },
  UA: { iata: "UA", name: "United Airlines" },
  AC: { iata: "AC", name: "Air Canada" },
  AM: { iata: "AM", name: "Aeroméxico" },
  TK: { iata: "TK", name: "Turkish Airlines" },
  EK: { iata: "EK", name: "Emirates" },
  QR: { iata: "QR", name: "Qatar Airways" },
  FR: { iata: "FR", name: "Ryanair" },
  VY: { iata: "VY", name: "Vueling" },
  U2: { iata: "U2", name: "easyJet" },
  W4: { iata: "W4", name: "Wizz Air" },
  W6: { iata: "W6", name: "Wizz Air" },
  LL: { iata: "LL", name: "LEVEL" },
  DM: { iata: "DM", name: "Arajet" },
};

/** Mapeo inverso de nombres textuales o variantes a código IATA. */
const NAME_TO_IATA: Record<string, string> = {
  "aerolineas argentinas": "AR",
  "aerolíneas argentinas": "AR",
  "aerolineas": "AR",
  "flybondi": "FO",
  "jetsmart": "JA",
  "jetsmart argentina": "WJ",
  "latam": "LA",
  "latam airlines": "LA",
  "latam brasil": "JJ",
  "iberia": "IB",
  "iberia express": "I2",
  "air europa": "UX",
  "american": "AA",
  "american airlines": "AA",
  "avianca": "AV",
  "copa": "CM",
  "copa airlines": "CM",
  "gol": "G3",
  "gol linhas aereas": "G3",
  "azul": "AD",
  "azul linhas aereas": "AD",
  "sky": "H2",
  "sky airline": "H2",
  "boliviana de aviacion": "OB",
  "boliviana de aviación": "OB",
  "boa": "OB",
  "air france": "AF",
  "klm": "KL",
  "lufthansa": "LH",
  "swiss": "LX",
  "british airways": "BA",
  "ita airways": "AZ",
  "alitalia": "AZ",
  "tap": "TP",
  "tap portugal": "TP",
  "tap air portugal": "TP",
  "delta": "DL",
  "delta air lines": "DL",
  "united": "UA",
  "united airlines": "UA",
  "air canada": "AC",
  "aeromexico": "AM",
  "aeroméxico": "AM",
  "turkish": "TK",
  "turkish airlines": "TK",
  "emirates": "EK",
  "qatar": "QR",
  "qatar airways": "QR",
  "ryanair": "FR",
  "vueling": "VY",
  "easyjet": "U2",
  "wizz air": "W6",
  "level": "LL",
  "arajet": "DM",
};

/** Limpia y normaliza una cadena para búsqueda (sin tildes, minúsculas, espacios simples). */
function normalizeStr(s: string): string {
  return (s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * Resuelve el código IATA (2 caracteres) de una aerolínea.
 * Acepta códigos directos ("AR", "IB") o nombres ("Aerolineas Argentinas", "American Airlines").
 */
export function airlineIata(carrierOrName: string): string {
  if (!carrierOrName) return "—";
  const raw = carrierOrName.trim();
  const upper = raw.toUpperCase();

  // Si ya es un código de 2 caracteres conocido:
  if (AIRLINES[upper]) return upper;

  // Si son 2 caracteres alfanuméricos directos:
  if (/^[A-Z0-9]{2}$/.test(upper)) return upper;

  // Buscar por nombre normalizado:
  const norm = normalizeStr(raw);
  if (NAME_TO_IATA[norm]) return NAME_TO_IATA[norm];

  // Coincidencias parciales en el diccionario:
  for (const [key, iata] of Object.entries(NAME_TO_IATA)) {
    if (norm.includes(key)) return iata;
  }

  // Fallback: iniciales (ej. "Air Canada" -> "AC")
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return raw.slice(0, 2).toUpperCase();
}

/**
 * Devuelve el nombre comercial legible de una aerolínea.
 * Si recibe "AR" devuelve "Aerolíneas Argentinas". Si no lo conoce, devuelve el valor original.
 */
export function airlineName(carrierOrName: string): string {
  if (!carrierOrName) return "Aerolínea";
  const iata = airlineIata(carrierOrName);
  if (AIRLINES[iata]) return AIRLINES[iata].name;
  return carrierOrName.trim();
}

/**
 * URL del logo de la aerolínea desde CDN de aviación en alta resolución.
 */
export function airlineLogoUrl(carrierOrName: string): string {
  const iata = airlineIata(carrierOrName);
  // Kiwi provee logos limpios en PNG transparente 64x64 por código IATA
  return `https://images.kiwi.com/airlines/64/${encodeURIComponent(iata)}.png`;
}
