/**
 * Tools propias del agente de la app (no las tiene el servidor MCP): las ejecuta el
 * orquestador, no el registry, porque no tocan proveedores ni el dataset.
 *  - ask_user: una pregunta con opciones; corta el turno (la UI muestra botones).
 *  - set_markup: quote-mutation; vuelve SIEMPRE como cambio pendiente.
 */

import { z } from "zod";
import { zodToJsonSchema } from "./jsonSchema";
import type { ToolSpec } from "./model";

export const ASK_USER = "ask_user";
export const SET_MARKUP = "set_markup";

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
  ];
}
