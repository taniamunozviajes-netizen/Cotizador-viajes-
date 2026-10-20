/**
 * Banco de evaluación del copiloto (Fase 0 de AUDITORIA-CHAT-COPILOTO-2026-10-20 §13).
 *
 * Cada caso describe una instrucción del vendedor, el estado de partida y el ESTADO
 * esperado después del turno (intención aplicada, cambios pendientes de confirmar,
 * ruteo, plan de búsqueda, rankings). Nunca se compara el texto de la respuesta.
 *
 * Dos capas:
 *  - "router": lo verifica hoy, sin red, el runner determinista (`runner.ts`) sobre el
 *    ruteo actual (routeInput → refine / interpret con LLM mockeado → planSearch).
 *  - "agent": necesita el agente con herramientas (Fases 2–5). Queda escrito con lo
 *    esperado para que el runner del agente lo corra contra modelos con tools mockeadas.
 *
 * Los casos son datos (cases.json) para que el mismo banco sirva para elegir modelo.
 */

import type { CopilotRoute } from "../thread";
import type { QuoteIntent } from "@/lib/quote/session";

export interface EvalState {
  intent: QuoteIntent;
  hasGrid?: boolean;
  hasFlights?: boolean;
  hasResearch?: boolean;
}

export interface PlanExpectation {
  shape?: string;
  /** Fechas de salida que el plan recorre (cantidad). */
  datesCount?: number;
  firstDate?: string;
  lastDate?: string;
  departureDate?: string;
  windowDays?: number;
  nightsMin?: number;
  nightsMax?: number;
  origins?: string[];
  destinations?: string[];
  /** Llamadas a Ignav estimadas en el plan (lo que se muestra antes de gastar). */
  ignavCalls?: number;
  /** El plan avisa algo que contiene este texto (en la ficha / el costo). */
  noteIncludes?: string;
}

export interface EvalExpectation {
  /** Ruta (o rutas aceptables) a la que va la instrucción. */
  route?: CopilotRoute | CopilotRoute[];
  /** Subconjunto que debe tener la intención APLICADA a la sesión tras el turno. */
  applied?: Partial<QuoteIntent> & Record<string, unknown>;
  /** Claves de la intención aplicada que deben quedar idénticas a las del estado inicial. */
  appliedUnchanged?: (keyof QuoteIntent)[];
  /** Subconjunto de la intención PROPUESTA (diff a confirmar). `null` = no debe haber propuesta. */
  pending?: (Partial<QuoteIntent> & Record<string, unknown>) | null;
  /** Claves de la propuesta que deben conservar el valor del estado inicial. */
  pendingUnchanged?: (keyof QuoteIntent)[];
  /** ¿El turno deja los resultados en pantalla desactualizados (hay que volver a buscar)? */
  needsSearch?: boolean;
  /** Plan de búsqueda de la intención resultante (aplicada, o la propuesta si la hay). */
  plan?: PlanExpectation;
  /** Rankings nombrados que deben existir sobre el dataset de la búsqueda (con id y fecha). */
  rankings?: string[];
  /** Cantidad de fechas distintas en el dataset que se buscó. */
  datesConsidered?: number;
}

export interface EvalCase {
  /** Número del §13 (1–19) o un id de hallazgo extra ("H2"…). */
  id: string;
  title: string;
  /** Qué falla detecta. */
  detects: string;
  layer: "router" | "agent";
  /** Fase del plan en la que el caso debe pasar. */
  phase: number;
  /** Instrucción del vendedor. */
  input: string;
  state: EvalState;
  /** "Hoy" del caso (YYYY-MM-DD); las fechas de los casos no vencen con el reloj real. */
  today?: string;
  /** JSON que devuelve el LLM mockeado cuando el turno va a "interpret". */
  llmIntent?: Record<string, unknown>;
  expect: EvalExpectation;
  /**
   * Si está, el caso REPRODUCE hoy ese hallazgo: el test se marca como fallo esperado
   * (`it.fails`) hasta que el arreglo lo saca de acá.
   */
  knownFailure?: string;
  /** Para los casos "agent": tool calls esperadas, en texto (contrato futuro). */
  expectedTools?: string[];
}
