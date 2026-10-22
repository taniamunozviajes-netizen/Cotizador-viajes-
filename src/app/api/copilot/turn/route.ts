/**
 * POST /api/copilot/turn — un pedido al copiloto agente (Fase 3), por SSE.
 *
 * Solo con `COPILOT_AGENT=1` (si no, 404 y la UI sigue con el router viejo). El
 * cliente manda el pedido, la intención de la cotización, el estado estructurado del
 * copiloto y el historial reciente; el server corre el loop de tool calling y emite:
 *
 *   event: plan        → las llamadas pagas que el modelo quiere hacer, con su costo
 *   event: tool_start  → arranca una tool
 *   event: tool_end    → terminó (ok/error, costo, ms)
 *   event: results     → lo que trajo esa tool, para las pestañas Vuelos / Fechas (en vivo)
 *   event: pending     → un cambio pendiente (diff del pedido, markup, plan sobre el tope)
 *   event: ask         → una pregunta con opciones
 *   event: options     → tarjetas: los rankings consultados, con fuente (Fase 4)
 *   event: initiative  → ahorro cercano / proponer las 3 alternativas (Fase 4)
 *   event: activity    → el registro del pedido en vivo (pestaña Actividad IA)
 *   event: text        → el texto de la respuesta, en partes (ya pasó la guarda numérica)
 *   event: done        → estado nuevo + gasto + fuente de la respuesta
 *   (después de `done`, si una fuente lenta quedó cargando, siguen llegando `results` y
 *    `activity` hasta que termina — como mucho BACKGROUND_MAX_MS — y recién ahí cierra)
 *   event: error       → no se pudo correr el turno
 *
 * Cortar la conexión ("Detener") aborta el modelo y los proveedores en vuelo.
 * Toda la contabilidad (IA + proveedores + tope) queda en `.metrics/ai-turns.jsonl`.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { copilotConfig } from "@/lib/config";
import { todayInAgencyTz } from "@/lib/dates";
import { startAiTurn } from "@/lib/ai/turnLog";
import { withRequest } from "@/lib/requestContext";
import { sseResponse } from "@/lib/sse";
import { EMPTY_SEARCH_STATE, sanitizeSearchState } from "@/lib/copilot/state";
import { inProcessApi, inProcessApiEvents } from "@/lib/copilot/tools/api";
import { agentModelId, openRouterChatModel, isMockAgentModel } from "@/lib/copilot/agent/model";
import { mockChatModel } from "@/lib/copilot/agent/mockModel";
import { AgentAbortedError, BACKGROUND_MAX_MS, runAgentTurn } from "@/lib/copilot/agent/orchestrator";
import type { QuoteIntent } from "@/lib/quote/session";

const bodySchema = z.object({
  message: z.string().trim().min(1).max(2000),
  trip: z.record(z.unknown()).default({}),
  state: z.unknown().optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) }))
    .max(40)
    .optional(),
  markupPercent: z.number().min(0).max(100).optional(),
  approvedPlan: z
    .array(z.object({ tool: z.string().min(1).max(40), args: z.record(z.unknown()), estimateUsd: z.number().min(0).max(5) }))
    .max(10)
    .optional(),
  /** Opciones de la cotización, sin los snapshots crudos (get_quote, borrador). */
  quote: z
    .array(
      z.object({
        id: z.string().max(60),
        label: z.string().max(60),
        markupPercent: z.number().min(0).max(1000),
        rounding: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(10)]),
        items: z
          .array(
            z.object({
              id: z.string().max(200),
              kind: z.enum(["flight", "hotel", "transfer", "insurance", "extra"]),
              title: z.string().max(300),
              netUsd: z.number(),
              markupPercent: z.number().optional(),
              pricedPax: z.number().int().min(1).max(20),
              status: z.enum(["confirmed", "estimated", "reference", "stale"]),
              source: z.string().max(60),
            }),
          )
          .max(30),
      }),
    )
    .max(12)
    .optional(),
});

export const POST = withRequest("copilot/turn", async (req, rc) => {
  const cfg = copilotConfig();
  if (!cfg.agentEnabled) {
    return NextResponse.json({ error: { code: "agent_disabled", message: "El copiloto agente está apagado (COPILOT_AGENT)." } }, { status: 404 });
  }
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "validation_error", message: "Pedido inválido para el copiloto.", details: parsed.error.flatten().fieldErrors } },
      { status: 422 },
    );
  }
  const body = parsed.data;
  const state = sanitizeSearchState(body.state) ?? EMPTY_SEARCH_STATE;

  return sseResponse(rc.signal, async (send, signal) => {
    const turn = startAiTurn(rc.requestId, rc.route, { signal, log: rc.log });
    try {
      const result = await runAgentTurn(
        {
          message: body.message,
          trip: body.trip as QuoteIntent,
          state,
          history: body.history,
          budgetUsd: cfg.budgetUsd,
          markupPercent: body.markupPercent,
          approvedPlan: body.approvedPlan,
          today: todayInAgencyTz(),
          quote: body.quote,
          savingsThresholdUsd: cfg.savingsThresholdUsd,
        },
        {
          model: isMockAgentModel() ? mockChatModel : openRouterChatModel(),
          modelId: isMockAgentModel() ? "mock" : agentModelId(),
          api: inProcessApi,
          apiEvents: inProcessApiEvents,
          signal,
          emit: (e) => {
            const { type, ...data } = e;
            send(type, data);
          },
          onLlm: (usage, error) => turn.record(usage, error),
        },
      );
      turn.finish({ outcome: `${result.source}:${result.stoppedBy}`, agent: result.accounting });
      send("done", {
        text: result.text,
        source: result.source,
        stoppedBy: result.stoppedBy,
        state: result.state,
        pending: result.pending,
        ask: result.ask,
        rankings: result.rankings,
        why: result.why,
        initiatives: result.initiatives,
        tripFill: result.tripFill,
        activityId: result.activity.id,
        spent: result.spent,
        budgetUsd: cfg.budgetUsd,
        model: agentModelId(),
        background: result.background.pending,
      });
      // La respuesta ya salió; lo que quedó cargando (ITA, la verificación de la grilla)
      // sigue llenando la pestaña por este mismo stream. "Detener" lo corta.
      if (result.background.pending) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([result.background.settled, new Promise<void>((r) => (timer = setTimeout(r, BACKGROUND_MAX_MS)))]);
        clearTimeout(timer);
        result.background.abort();
      }
    } catch (err) {
      if (err instanceof AgentAbortedError || signal.aborted) {
        turn.finish({ outcome: "aborted", error: "aborted", agent: err instanceof AgentAbortedError ? err.accounting : undefined });
        rc.log.info("copilot.turn.cancelled");
        return;
      }
      turn.finish({ error: err });
      rc.log.error("copilot.turn", { status: "error", error: err });
      send("error", { error: { code: "agent_error", message: "El copiloto no pudo completar el pedido." } });
    }
  });
});
