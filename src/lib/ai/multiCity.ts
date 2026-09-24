/**
 * Detección de pedidos MULTI-CITY que el sistema todavía no sabe servir.
 *
 * El problema que resuelve no es técnico, es de decisión. El plan dice que el
 * multi-city nativo (F9) solo se construye "si se registran pedidos reales".
 * Pero hoy, si un vendedor escribe "Madrid, después Roma, después vuelvo", el
 * sistema lo interpreta como COMPARACIÓN de destinos —"¿cuál de los dos
 * conviene?"— y nadie se entera de que pidió otra cosa. Sin registro, el
 * criterio de entrada es inverificable: no se puede afirmar "no hubo demanda"
 * cuando no había con qué verla.
 *
 * La distinción que hace todo el trabajo:
 *
 *   COMPARAR  "Madrid o Roma, lo que salga mejor"      → ya se sirve (research)
 *   RECORRER  "Madrid, después Roma, después vuelvo"   → NO se sirve (F9)
 *
 * Son dos pedidos distintos con las mismas ciudades. Lo que los separa es la
 * SECUENCIA seguida de una CIUDAD: "después a Roma", "y de ahí a Lisboa".
 *
 * Esto NO implementa multi-city. Lo detecta, avisa honestamente que no se puede
 * servir, y lo deja registrado para que la decisión de construirlo se tome con
 * datos. Prometer algo que no se puede cumplir es peor que decir que no.
 */

import { extractRouteFromCities } from "./cityIata";

/** Qué forma tiene el pedido, según cómo se nombran las ciudades. */
export type RouteShape =
  /** "Madrid o Roma": comparar cuál conviene. El research ya lo hace. */
  | "compare"
  /** "Madrid, después Roma": recorrer en secuencia. Todavía no se sirve. */
  | "sequence"
  /** Ida y vuelta simple, o no hay suficientes ciudades para decidir. */
  | "simple";

export interface MultiCitySignal {
  shape: RouteShape;
  /** Ciudades en el orden en que aparecen (IATA). */
  stops: string[];
  /** Qué frase disparó la detección de secuencia. Para explicar, no para adivinar. */
  matchedPhrase: string | null;
  /**
   * true si el sistema NO puede servir este pedido tal como se lo pidió. Es lo
   * que se registra y lo que la UI usa para avisar sin prometer.
   */
  unsupported: boolean;
}

/**
 * Frases que indican SECUENCIA, no alternativa. Gana la más larga, para que
 * "y después a" no se reporte como "después a".
 *
 * Todas terminan en " a " (exigen una ciudad detrás) o nombran la forma de viaje.
 * Deliberadamente conservador: ante la duda se asume comparación, que sí se
 * sirve. Decirle a un vendedor "no puedo hacer esto" cuando sí se puede es peor
 * que no detectar el caso.
 */
const SEQUENCE_PHRASES = [
  "y de ahi a",
  "y desde ahi a",
  "y luego a",
  "y despues a",
  "de ahi a",
  "desde ahi a",
  "luego a",
  "despues a",
  "seguimos a",
  "continuo a",
  "multi city",
  "multidestino",
  "multi destino",
  "open jaw",
] as const;

/**
 * Frases DESCARTADAS y por qué, para que nadie las vuelva a agregar sin pensarlo.
 * Las encontró la batería de tests probando comparaciones legítimas:
 *
 *   "primero"   → "Madrid, Roma o Barcelona, primero quiero ver precios"
 *                 Ordena la conversación, no el itinerario.
 *   "y de ahi"  → "Madrid, Roma o París, y de ahí elijo cuál conviene"
 *                 Conector de decisión. Solo cuenta con " a " detrás ("y de ahi a Roma").
 *   "sigo a"    → "Madrid, Roma o Barcelona, sigo a la espera"
 *                 Coloquialismo.
 *   "y luego" / "y despues" / "para luego" sueltos → mismo problema: sin " a "
 *                 delante de una ciudad, son muletillas del habla.
 *
 * El criterio que quedó: una frase solo entra si exige una CIUDAD detrás (termina
 * en " a ") o si nombra la forma de viaje explícitamente ("multi city", "open jaw").
 * Marcar como no-servible algo que el research SÍ sabe hacer es el error caro.
 */

/** Normaliza: minúsculas, sin tildes, espacios colapsados. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** La frase de secuencia presente en el texto, o null. Gana la más específica. */
export function sequencePhraseOf(text: string): string | null {
  const norm = ` ${normalize(text)} `;
  let best: string | null = null;
  for (const phrase of SEQUENCE_PHRASES) {
    if (norm.includes(` ${phrase} `) || norm.includes(` ${phrase}`)) {
      if (!best || phrase.length > best.length) best = phrase;
    }
  }
  return best;
}

/**
 * ¿Qué forma tiene este pedido? PURO.
 *
 * Requiere 3+ ciudades para hablar de secuencia: con dos, "Buenos Aires a
 * Madrid" es un ida y vuelta común, por más que diga "después" en otra parte
 * de la frase.
 */
export function detectRouteShape(brief: string): MultiCitySignal {
  const route = extractRouteFromCities(brief);
  const stops = [...route.origins, ...route.destinations];
  const phrase = sequencePhraseOf(brief);

  // Con menos de 3 ciudades no hay itinerario que recorrer.
  if (stops.length < 3) {
    return { shape: "simple", stops, matchedPhrase: null, unsupported: false };
  }

  if (phrase) {
    return { shape: "sequence", stops, matchedPhrase: phrase, unsupported: true };
  }

  // 3+ ciudades sin marca de secuencia: es comparación, y eso sí se sirve.
  return { shape: "compare", stops, matchedPhrase: null, unsupported: false };
}

/**
 * Qué decirle al vendedor. Honesto sobre el límite y útil sobre la alternativa:
 * el sistema no arma el multi-city en un ticket, pero sí puede cotizar los
 * tramos por separado (que es lo que hoy realmente puede vender).
 */
export function unsupportedMessage(s: MultiCitySignal): string {
  if (!s.unsupported) return "";
  const ruta = s.stops.join(" → ");
  return `Entendí un viaje por etapas (${ruta}). Todavía no puedo cotizarlo como un solo ticket: puedo buscar cada tramo por separado y sumarlos, pero van a ser tickets independientes.`;
}
