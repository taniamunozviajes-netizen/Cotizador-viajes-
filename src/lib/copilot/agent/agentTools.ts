/**
 * Tools propias del agente de la app (no las tiene el servidor MCP): las ejecuta el
 * orquestador, no el registry, porque no tocan proveedores ni el dataset.
 *  - ask_user: una pregunta con opciones; corta el turno (la UI muestra botones).
 *  - set_markup: quote-mutation; vuelve SIEMPRE como cambio pendiente.
 *  - draft_quote_option (Fase 4): arma una alternativa del borrador (Económica /
 *    Equilibrada / Cómoda) con neto, markup y venta deterministas; quote-mutation.
 *  - get_quote (Fase 4): lee las opciones de la cotización con sus totales (gratis).
 */

import { z } from "zod";
import { zodToJsonSchema } from "./jsonSchema";
import type { ToolSpec } from "./model";

export const ASK_USER = "ask_user";
export const SET_MARKUP = "set_markup";
export const DRAFT_QUOTE = "draft_quote_option";
export const GET_QUOTE = "get_quote";

export const askUserInput = z
  .object({
    question: z.string().min(3).max(300),
    options: z.array(z.string().min(1).max(80)).min(2).max(4),
  })
  .strict();

export const setMarkupInput = z
  .object({
    percent: z.number().min(0).max(100),
    reason: z.string().max(200).optional(),
  })
  .strict();

export const draftQuoteInput = z
  .object({
    tier: z.enum(["economica", "equilibrada", "comoda"]),
    /** Itinerario del dataset; si se omite, el sistema elige el del nivel (determinista). */
    itineraryId: z.string().min(1).max(60).optional(),
    /** Markup distinto del configurado (override del ítem). */
    markupPercent: z.number().min(0).max(100).optional(),
  })
  .strict();

export const getQuoteInput = z.object({}).strict();

export function agentOnlySpecs(): ToolSpec[] {
  return [
    {
      name: ASK_USER,
      description:
        "Le hace UNA pregunta a la vendedora con 2 a 4 opciones concretas (se muestran como botones) y termina el turno. " +
        "Usala solo si la respuesta cambia mucho el resultado o el gasto; si no, asumí y declaralo.",
      parameters: zodToJsonSchema(askUserInput),
    },
    {
      name: SET_MARKUP,
      description:
        "Propone cambiar el markup (%) de la opción activa de la cotización. NO lo aplica: queda como cambio pendiente que la vendedora confirma. " +
        "Nunca manda ni reserva nada.",
      parameters: zodToJsonSchema(setMarkupInput),
    },
    {
      name: DRAFT_QUOTE,
      description:
        "Arma UNA alternativa del borrador de cotización para el cliente: tier economica (la más barata), equilibrada (mejor " +
        "precio/calidad) o comoda (menos escalas y más cortas). Si no pasás itineraryId, el sistema elige el del nivel. Devuelve " +
        "neto, markup y venta calculados por el sistema. Solo tarifas reservables. NO la aplica: queda pendiente para que la " +
        "vendedora la confirme. Para \"armá 3 alternativas\" llamala 3 veces (una por tier).",
      parameters: zodToJsonSchema(draftQuoteInput),
    },
    {
      name: GET_QUOTE,
      description:
        "Lee las opciones de la cotización (1, 2, 3… en orden) con sus ítems y totales calculados por el sistema: neto, venta, " +
        "ganancia (margen) y % de margen. Usala para \"¿cuánto gano con la opción 2?\": nunca calcules el margen a mano.",
      parameters: zodToJsonSchema(getQuoteInput),
    },
  ];
}
