/**
 * Modelo SIMULADO del agente, para recorrer la UI en local sin llamar a ningún LLM
 * (`COPILOT_AGENT_MODEL=mock`). Es un guion por reglas, no una IA: entiende unos pocos
 * pedidos de prueba y arma las mismas tool calls que haría un modelo real, así el
 * orquestador, la política de gasto, la guarda numérica y la UI corren de verdad.
 *
 *  - "…de TUC a BUE entre el 01/01 y el 30/01…" → calendario ITA + Google, detalle de
 *    la ventana (referencia), query_flights (escala más corta y/o más barato) y
 *    confirm_bookable en Ignav → respuesta con los ids y los dos precios;
 *  - "armá 3 alternativas" → draft_quote_option × 3;
 *  - "¿cuánto gano con la opción N?" → get_quote.
 *
 * Nunca se usa en producción ni en el banco (el banco tiene su modelo grabado).
 */

import type { ChatMessage, ChatModel, ChatResponse, ToolCall } from "./model";

const CITY_AIRPORTS: Record<string, string[]> = { BUE: ["AEP", "EZE"], SAO: ["GRU", "CGH"], RIO: ["GIG", "SDU"] };

const usage = { model: "mock", promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, latencyMs: 0 };

function userRequest(messages: ChatMessage[]): { text: string; today: string } {
  const first = messages.find((m) => m.role === "user")?.content ?? "";
  const today = /Hoy es (\d{4}-\d{2}-\d{2})/.exec(first)?.[1] ?? new Date().toISOString().slice(0, 10);
  const text = first.split("Pedido de la vendedora:\n")[1] ?? first;
  return { text, today };
}

function toolResults(messages: ChatMessage[]): { name: string; output: Record<string, unknown> | null }[] {
  return messages
    .filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")
    .map((m) => {
      try {
        const parsed = JSON.parse(m.content) as { ok: boolean; output?: Record<string, unknown> };
        return { name: m.name, output: parsed.ok ? (parsed.output ?? {}) : null };
      } catch {
        return { name: m.name, output: null };
      }
    });
}

/** "01/01" → la próxima fecha con ese día y mes desde hoy. */
function nextDate(dm: string, today: string): string {
  const [d, m] = dm.split("/").map(Number);
  let y = Number(today.slice(0, 4));
  const iso = (yy: number) => `${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (iso(y) < today) y++;
  return iso(y);
}

function datesBetween(a: string, b: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${b}T00:00:00Z`);
  for (let t = Date.parse(`${a}T00:00:00Z`); t <= end && out.length < 60; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

let seq = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `mock_${++seq}`, name, arguments: JSON.stringify(args) });
const tools = (...calls: ToolCall[]): ChatResponse => ({ content: null, toolCalls: calls, usage });
const say = (content: string): ChatResponse => ({ content, toolCalls: [], usage });
const usd = (n: unknown) => `US$ ${Math.round(Number(n)).toLocaleString("es-AR")}`;

type Top = { id: string; totalUsd: number; perPersonUsd: number; pax: number; source: string; departureDate: string; longestLayoverMinutes: number | null }[];

/** Demora por paso (`COPILOT_MOCK_DELAY_MS`): deja ver el plan en vivo y probar "Detener". */
function pause(signal?: AbortSignal): Promise<void> {
  const ms = Number(process.env.COPILOT_MOCK_DELAY_MS ?? 0);
  const abort = () => Object.assign(new Error("aborted"), { name: "AbortError" });
  if (signal?.aborted) return Promise.reject(abort());
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(abort())), { once: true });
  });
}

export const mockChatModel: ChatModel = async (req) => {
  await pause(req.signal);
  const { text, today } = userRequest(req.messages);
  const lower = text.toLowerCase();
  const done = toolResults(req.messages);
  const ran = (name: string) => done.filter((r) => r.name === name);
  const textOnly = req.toolChoice === "none";

  // Borrador de 3 alternativas.
  if (/alternativa|borrador/.test(lower)) {
    const drafts = ran("draft_quote_option");
    if (!drafts.length && !textOnly) {
      return tools(call("draft_quote_option", { tier: "economica" }), call("draft_quote_option", { tier: "equilibrada" }), call("draft_quote_option", { tier: "comoda" }));
    }
    const ok = drafts.map((d) => d.output).filter((o): o is Record<string, unknown> => !!o);
    if (!ok.length) return say("No tengo tarifas reservables cargadas para armar el borrador: primero busquemos vuelos.");
    return say(`Te dejé el borrador para confirmar: ${ok.map((o) => `${o.label} ${o.itineraryId} (venta ${usd(o.sellTotalUsd)} en total)`).join(", ")}. Todas reservables; nada se reserva hasta que lo confirmes.`);
  }

  // Margen de una opción.
  const optMatch = /opci[oó]n\s*(\d+)/.exec(lower);
  if (/gano|ganancia|margen/.test(lower)) {
    const q = ran("get_quote")[0];
    if (!q && !textOnly) return tools(call("get_quote", {}));
    const options = (q?.output?.options as { index: number; label: string; totals: { netTotalUsd: number; totalUsd: number; marginTotalUsd: number } }[]) ?? [];
    const o = options[(Number(optMatch?.[1] ?? 1) || 1) - 1];
    if (!o) return say("Esa opción no existe en la cotización.");
    return say(`Con la opción ${o.index} (${o.label}) ganás ${usd(o.totals.marginTotalUsd)}: neto ${usd(o.totals.netTotalUsd)} y venta ${usd(o.totals.totalUsd)} en total.`);
  }

  // Vuelos en una ventana: "de TUC a BUE entre el 01/01 y el 30/01".
  // Como un modelo real con el prompt: calendario ITA + Google → detalle (referencia) →
  // consultas → confirmación en Ignav de las mejores → respuesta con los dos precios.
  const route = /\bde\s+([A-Za-z]{3})\s+a\s+([A-Za-z]{3})\b/i.exec(text);
  const window = /(\d{1,2}\/\d{1,2})\D+(\d{1,2}\/\d{1,2})/.exec(text);
  if (route && window) {
    const origins = CITY_AIRPORTS[route[1].toUpperCase()] ?? [route[1].toUpperCase()];
    const destinations = CITY_AIRPORTS[route[2].toUpperCase()] ?? [route[2].toUpperCase()];
    const dates = datesBetween(nextDate(window[1], today), nextDate(window[2], today));
    const calendars = ran("price_calendar");
    const search = ran("search_flights")[0];
    if (!calendars.length && !search && !textOnly) {
      return tools(...destinations.map((d) => call("price_calendar", { origin: origins[0], destination: d, startDate: dates[0], days: Math.max(7, dates.length), adults: 1 })));
    }
    if (!search && !textOnly) {
      return tools(call("search_flights", { origins, destinations, departureDates: dates, adults: 1 }));
    }
    if (!search?.output) return say("La búsqueda en ITA y Google falló. Probá mover las fechas o buscar desde otro aeropuerto.");
    const queries = ran("query_flights");
    const wantShort = /escala/.test(lower);
    const wantCheap = /barat/.test(lower) || !wantShort;
    if (!queries.length && !textOnly) {
      const sid = String(search.output.searchId);
      return tools(
        ...(wantShort ? [call("query_flights", { searchIds: [sid], sort: { by: "shortestLayover" }, limit: 3 })] : []),
        ...(wantCheap ? [call("query_flights", { searchIds: [sid], sort: { by: "cheapest" }, limit: 3 })] : []),
      );
    }
    const tops = queries.map((q) => ((q.output?.top as Top) ?? [])[0]).filter(Boolean);
    const [shortest, cheapest] = wantShort ? [tops[0], tops[1]] : [undefined, tops[0]];
    const confirms = ran("confirm_bookable");
    const toConfirm = [...new Set([shortest, cheapest].filter((r): r is Top[number] => !!r && r.source !== "bookable").map((r) => r.id))];
    if (!confirms.length && toConfirm.length && !textOnly) return tools(call("confirm_bookable", { ids: toConfirm }));
    type Match = { id: string; status: string; bookableId?: string; bookableTotalUsd?: number; referenceSource?: string };
    const matches = confirms.flatMap((c) => (c.output?.matches as Match[] | undefined) ?? []);
    const line = (label: string, r: Top[number] | undefined) => {
      if (!r) return "";
      const m = matches.find((x) => x.id === r.id);
      const src = r.source === "bookable" ? "reservable" : "referencia";
      const confirmed =
        m?.status === "confirmed" && typeof m.bookableTotalUsd === "number"
          ? ` En Ignav: ${m.bookableId} a ${usd(m.bookableTotalUsd)}, reservable.`
          : m
            ? " No está en Ignav: no se puede vender así."
            : "";
      return `${label}: ${r.id} (${usd(r.totalUsd)}, ${src}).${confirmed}`;
    };
    const lines = [
      `Miré el calendario de ITA y Google y ${search.output.itineraries} itinerarios del período (referencia).`,
      line("Escala más corta", shortest),
      line("Más barato", cheapest),
      "Supuestos: 1 adulto, solo ida.",
    ];
    return say(lines.filter(Boolean).join(" "));
  }

  return say("(Modelo de prueba) Probá: “los vuelos con las escalas más cortas entre el 01/01 y el 30/01 de TUC a BUE, y también el más barato”.");
};
