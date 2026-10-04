/**
 * POST /api/ai/parse-intent — interpreta el brief COMPLETO del cliente (F3 ampliado).
 *
 * Recibe un pedido en lenguaje natural ("Córdoba a Madrid, 2 adultos, entre el 10 y
 * 15 de octubre, 7 a 10 noches, barato sin escalas largas, ~USD 5000") y devuelve la
 * intención estructurada (ruta, ventana, noches, pax) + el PreferenceProfile (pesos +
 * restricciones) para planificar la búsqueda masiva y alimentar el ranking. La IA solo
 * INTERPRETA; si falla o no hay key, cae a la heurística determinista. Nunca reserva ni
 * fija precios. La interpretación la CONFIRMA el humano en la UI antes de buscar.
 *
 * Deja `/api/ai/parse-brief` intacto (compat con el ScoringPanel actual y el MCP).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { parseIntent } from "@/lib/ai/parseIntent";
import { detectRouteShape, unsupportedMessage } from "@/lib/ai/multiCity";
import { unservedStore } from "@/lib/ai/unservedStore";
import { callOpenRouter } from "@/lib/ai/openrouter";
import type { LLMCaller } from "@/lib/ai/explain";
import { openRouterConfig } from "@/lib/config";
import { withRequest } from "@/lib/requestContext";

/**
 * Caller de IA para la INTENCIÓN: JSON estructurado, no una frase. Necesita más
 * tokens (un brief largo/complejo trunca los 220 default de `explain` → JSON roto →
 * heurística) y más timeout (Novita/Kimi puede tardar en respuestas más largas).
 */
const intentLLM: LLMCaller = (system, user) =>
  callOpenRouter(system, user, { maxTokens: 900, timeoutMs: 30_000 });

const bodySchema = z.object({
  brief: z.string().min(1).max(1000),
});

export const POST = withRequest("ai/parse-intent", async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Escribí el pedido del cliente.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  // ¿Está la IA disponible? (hay key y no está en modo mock). Sirve para que la UI
  // distinga "la IA no respondió esta vez" de "falta configurar la key" cuando la
  // interpretación cae a heurística — nunca degradar en silencio.
  const cfg = openRouterConfig();
  const aiConfigured = !!cfg.apiKey && !cfg.useMock;

  const { intent, profile, source } = await parseIntent(parsed.data.brief, intentLLM);

  // ¿Pidió un viaje por etapas? El sistema todavía no arma multi-city en un solo
  // ticket, y hasta ahora eso se degradaba en silencio: el pedido se interpretaba
  // como "comparar destinos" y nadie se enteraba. Se registra para que la decisión
  // de construirlo (F9) se tome con demanda real y no con suposiciones.
  const shape = detectRouteShape(parsed.data.brief);
  if (shape.unsupported) {
    unservedStore.record({
      kind: "multi-city",
      stops: shape.stops,
      matchedPhrase: shape.matchedPhrase,
    });
  }

  return NextResponse.json({
    intent,
    weights: profile.weights,
    constraints: profile.constraints ?? {},
    source,
    aiConfigured,
    // La UI avisa el límite sin prometer lo que no puede cumplir.
    unsupported: shape.unsupported
      ? { kind: "multi-city" as const, message: unsupportedMessage(shape), stops: shape.stops }
      : undefined,
  });
});
