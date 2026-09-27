/**
 * cityIata — diccionario determinista NOMBRE DE CIUDAD → IATA (Fase 2).
 *
 * Sin la IA (o cuando no responde), `heuristicIntent` solo entendía IATAs escritos
 * en mayúscula ("COR a MAD"), no nombres ("Córdoba a Madrid"). Este mapa chico y
 * explícito cubre las ciudades comunes de la agencia para que la interpretación
 * básica NO degrade tanto: reconoce el nombre y propone su IATA (el humano confirma).
 *
 * NO es exhaustivo ni "inteligente": es un fallback. La IA sigue siendo la vía
 * principal para casos abiertos. Complementa a `flights/airportGeo` (que va al revés,
 * IATA→ciudad/país, para hoteles).
 */

/** Normaliza para comparar: minúsculas, sin acentos, espacios colapsados. */
export function normalizeCity(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Nombre de ciudad (normalizado) → IATA primario. Incluye alias ES/EN comunes. */
const CITY_IATA: Record<string, string> = {
  // Argentina (orígenes típicos)
  "buenos aires": "EZE",
  baires: "EZE",
  caba: "EZE",
  cordoba: "COR",
  rosario: "ROS",
  mendoza: "MDZ",
  // España
  madrid: "MAD",
  barcelona: "BCN",
  malaga: "AGP",
  "palma de mallorca": "PMI",
  mallorca: "PMI",
  // Italia
  roma: "FCO",
  rome: "FCO",
  milan: "MXP",
  milano: "MXP",
  venecia: "VCE",
  venice: "VCE",
  napoles: "NAP",
  naples: "NAP",
  // Francia
  paris: "CDG",
  niza: "NCE",
  nice: "NCE",
  // Reino Unido
  londres: "LHR",
  london: "LHR",
  // Alemania
  berlin: "BER",
  munich: "MUC",
  frankfurt: "FRA",
  // Portugal
  lisboa: "LIS",
  lisbon: "LIS",
  oporto: "OPO",
  porto: "OPO",
  // Resto de Europa
  amsterdam: "AMS",
  bruselas: "BRU",
  brussels: "BRU",
  zurich: "ZRH",
  viena: "VIE",
  vienna: "VIE",
  praga: "PRG",
  prague: "PRG",
  atenas: "ATH",
  athens: "ATH",
  // Estados Unidos
  "nueva york": "JFK",
  "new york": "JFK",
  miami: "MIA",
  "los angeles": "LAX",
  orlando: "MCO",
  // Brasil
  "san pablo": "GRU",
  "sao paulo": "GRU",
  "rio de janeiro": "GIG",
  rio: "GIG",
  salvador: "SSA",
  "salvador de bahia": "SSA",
  recife: "REC",
  fortaleza: "FOR",
  florianopolis: "FLN",
  maceio: "MCZ",
  natal: "NAT",
  "porto seguro": "BPS",
  "foz de iguazu": "IGU",
  "foz do iguacu": "IGU",
  // Resto de Américas
  santiago: "SCL",
  lima: "LIM",
  bogota: "BOG",
  "ciudad de mexico": "MEX",
  "mexico city": "MEX",
  cancun: "CUN",
  "punta cana": "PUJ",
  montevideo: "MVD",
};

/** IATA de un nombre de ciudad, o null si no está en el diccionario. */
export function cityToIata(name: string): string | null {
  return CITY_IATA[normalizeCity(name)] ?? null;
}

/** Todos los nombres conocidos (para escanear un texto), más largos primero. */
const CITY_NAMES = Object.keys(CITY_IATA).sort((a, b) => b.length - a.length);

/**
 * Extrae una ruta (orígenes/destinos) de un texto libre usando nombres de ciudad
 * conocidos. Si detecta el patrón "<ciudad A> a <ciudad B>", A es origen y B destino;
 * si no, devuelve todas las ciudades encontradas como destinos (origen vacío). Los
 * IATAs salen deduplicados y en orden de aparición. Determinista.
 */
export function extractRouteFromCities(brief: string): { origins: string[]; destinations: string[] } {
  const norm = normalizeCity(brief);
  // Ubica cada ciudad conocida por su primera posición en el texto normalizado.
  const hits: Array<{ iata: string; pos: number }> = [];
  const usedIata = new Set<string>();
  for (const name of CITY_NAMES) {
    const pos = norm.indexOf(name);
    if (pos === -1) continue;
    // Chequeo de límite de palabra (evita "rio" dentro de "prioridad").
    const before = pos === 0 ? " " : norm[pos - 1];
    const after = norm[pos + name.length] ?? " ";
    if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) continue;
    const iata = CITY_IATA[name];
    if (usedIata.has(iata)) continue;
    usedIata.add(iata);
    hits.push({ iata, pos });
  }
  hits.sort((a, b) => a.pos - b.pos);
  const iatas = hits.map((h) => h.iata);
  if (iatas.length === 0) return { origins: [], destinations: [] };

  // Patrón "A a B" (o "de A a B"): la 1ª ciudad es origen, el resto destinos.
  const hasSeparator = / a | hacia | -> |→/.test(` ${norm} `);
  if (iatas.length >= 2 && hasSeparator) {
    return { origins: [iatas[0]], destinations: iatas.slice(1) };
  }
  // Sin separador claro: todo son destinos candidatos (el humano pone el origen).
  return { origins: [], destinations: iatas };
}
