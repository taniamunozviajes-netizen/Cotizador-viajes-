/**
 * Elección del modelo del agente (Fase 3, T3.4): corre el banco del agente contra
 * modelos reales de OpenRouter, con los proveedores de vuelos FALSOS (0 búsquedas
 * pagas: solo se gasta en la IA) y un tope duro de gasto total.
 *
 *   npx vite-node --config vitest.config.ts scripts/eval-models.ts -- \
 *     [--models a,b] [--cases 1,3,15] [--max-usd 1] [--out docs/eval-modelos-2026-10.md]
 *
 * Métricas por modelo: casos correctos, precios inventados (borradores que no pasaron
 * la guarda numérica), costo US$, latencia p50/p90 por turno y errores de tool calling.
 * Umbral propuesto: ≥ 90 % correctos y 0 precios inventados; gana el más barato que lo pase.
 *
 * La key sale de OPENROUTER_API_KEY o de .env.local (nunca se imprime).
 */

import fs from "node:fs";
import path from "node:path";
import { AGENT_SCENARIOS } from "../src/lib/copilot/eval/agentScenarios";
import { runAgentScenario, type AgentObservation } from "../src/lib/copilot/eval/agent";
import { openRouterChatModel, type ChatModel } from "../src/lib/copilot/agent/model";

// Del más barato al más caro por token (precios de GET /api/v1/models, 2026-10-20).
const DEFAULT_MODELS = ["deepseek/deepseek-v4.1-flash", "anthropic/claude-haiku-5.5", "openai/gpt-5.6-luna", "moonshotai/kimi-k2"];
const PASS_RATE = 0.9;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function loadKey(): string | undefined {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  try {
    const env = fs.readFileSync(path.resolve(".env.local"), "utf8");
    const m = /^OPENROUTER_API_KEY=(.*)$/m.exec(env);
    return m?.[1].trim().replace(/^["']|["']$/g, "") || undefined;
  } catch {
    return undefined;
  }
}

class BudgetStop extends Error {}

interface CaseResult {
  id: string;
  title: string;
  passed: boolean;
  failures: string[];
  inventedDrafts: number;
  toolCallErrors: number;
  llmErrors: number;
  costUsd: number;
  turnMs: number[];
  llmCalls: number;
  error?: string;
}

interface ModelReport {
  model: string;
  cases: CaseResult[];
  costUsd: number;
  stoppedByBudget: boolean;
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

async function main() {
  const key = loadKey();
  const models = (arg("models") ?? DEFAULT_MODELS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const caseIds = arg("cases")?.split(",").map((s) => s.trim());
  const maxUsd = Number(arg("max-usd") ?? "1");
  const out = arg("out") ?? "docs/eval-modelos-2026-10.md";
  // Traza por caso (tool calls con args, texto, números rechazados): para diagnosticar.
  const tracePath = arg("trace");
  const trace: unknown[] = [];
  const scenarios = AGENT_SCENARIOS.filter((s) => !caseIds || caseIds.includes(s.id));
  if (!key) {
    console.error("Falta OPENROUTER_API_KEY (ni en el entorno ni en .env.local): no se puede correr la eval.");
    process.exit(2);
  }

  let spentTotal = 0;
  const reports: ModelReport[] = [];

  // En serie, en el orden pedido (del más barato al más caro): si se llega al tope, lo que
  // queda incompleto es lo más caro. El caso de 25 turnos va último en cada modelo.
  scenarios.sort((a, b) => Number(a.id === "15") - Number(b.id === "15"));
  for (const model of models) {
    await (async () => {
      const report: ModelReport = { model, cases: [], costUsd: 0, stoppedByBudget: false };
      reports.push(report);
      const base = openRouterChatModel({ model, apiKey: key, timeoutMs: 60_000 });
      for (const sc of scenarios) {
        const r: CaseResult = { id: sc.id, title: sc.title, passed: false, failures: [], inventedDrafts: 0, toolCallErrors: 0, llmErrors: 0, costUsd: 0, turnMs: [], llmCalls: 0 };
        const tracked: ChatModel = async (req) => {
          if (spentTotal >= maxUsd - 0.02) throw new BudgetStop(`tope de la eval (US$ ${maxUsd}) alcanzado`);
          r.llmCalls++;
          try {
            const res = await base(req);
            const c = res.usage.costUsd ?? 0;
            r.costUsd += c;
            report.costUsd += c;
            spentTotal += c;
            return res;
          } catch (e) {
            if (!(e instanceof BudgetStop)) r.llmErrors++;
            throw e;
          }
        };
        let obs: AgentObservation | null = null;
        try {
          obs = await runAgentScenario(sc, (_turn, onCall) => async (req) => {
            onCall();
            return tracked(req);
          });
        } catch (e) {
          r.error = (e as Error).message.slice(0, 200);
        }
        if (spentTotal >= maxUsd - 0.02) report.stoppedByBudget = true;
        if (obs) {
          r.failures = sc.check(obs);
          if (tracePath) {
            trace.push({
              model,
              case: sc.id,
              failures: r.failures,
              turns: obs.turns.map((t) => ({
                text: t.text,
                source: t.source,
                stoppedBy: t.stoppedBy,
                guard: t.accounting.guard,
                guardUnsupported: t.accounting.guardUnsupported,
                tools: t.toolCalls.map((c) => ({ name: c.name, ok: c.ok, args: c.args, error: c.error })),
                pending: t.pending.map((p) => p.action),
              })),
            });
          }
          for (const t of obs.turns) {
            if (t.stoppedBy === "llm_error") r.llmErrors++;
            r.toolCallErrors += t.toolCallErrors;
            r.inventedDrafts += t.accounting.guard === "retry" ? 1 : t.accounting.guard === "fallback" ? 2 : 0;
          }
          r.turnMs = obs.latenciesMs;
          r.passed = r.failures.length === 0 && r.llmErrors === 0;
        } else {
          r.failures = [r.error ?? "sin observación"];
        }
        report.cases.push(r);
        console.log(`${model.padEnd(32)} #${sc.id.padEnd(3)} ${r.passed ? "OK  " : "FAIL"} US$ ${r.costUsd.toFixed(4)}  ${r.failures.join(" | ").slice(0, 160)}`);
        if (report.stoppedByBudget) break;
      }
    })();
  }

  // ---------------------------------------------------------------- reporte
  const rows = reports
    .sort((a, b) => models.indexOf(a.model) - models.indexOf(b.model))
    .map((m) => {
      const n = m.cases.length;
      const ok = m.cases.filter((c) => c.passed).length;
      const invented = m.cases.reduce((a, c) => a + c.inventedDrafts, 0);
      const toolErr = m.cases.reduce((a, c) => a + c.toolCallErrors, 0);
      const llmErr = m.cases.reduce((a, c) => a + c.llmErrors, 0);
      const ms = m.cases.flatMap((c) => c.turnMs);
      const complete = n === scenarios.length && !m.stoppedByBudget;
      const passes = complete && ok / n >= PASS_RATE && invented === 0;
      return { m, n, ok, invented, toolErr, llmErr, p50: pct(ms, 50), p90: pct(ms, 90), complete, passes };
    });
  const winners = rows.filter((r) => r.passes).sort((a, b) => a.m.costUsd - b.m.costUsd);

  const lines: string[] = [];
  lines.push("# Eval de modelos del copiloto agente — 2026-10", "");
  lines.push(
    `Banco: ${scenarios.length} escenarios del agente (\`src/lib/copilot/eval/agentScenarios.ts\`), proveedores de vuelos FALSOS ` +
      "(0 búsquedas pagas), mismo prompt y mismas tools para todos los modelos, vía OpenRouter.",
    "",
  );
  lines.push(`Gasto total de la eval en IA: **US$ ${spentTotal.toFixed(4)}** (tope US$ ${maxUsd.toFixed(2)}).`, "");
  lines.push(`Umbral: ≥ ${PASS_RATE * 100} % de casos correctos y 0 precios inventados; gana el más barato que lo pase.`, "");
  lines.push("| Modelo | Correctos | Precios inventados* | Errores de tool calling | Errores de la IA | Costo US$ | Latencia p50 / p90 por turno | Pasa |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    lines.push(
      `| \`${r.m.model}\` | ${r.ok}/${r.n}${r.complete ? "" : " (incompleto)"} | ${r.invented} | ${r.toolErr} | ${r.llmErr} | ${r.m.costUsd.toFixed(4)} | ${(r.p50 / 1000).toFixed(1)} s / ${(r.p90 / 1000).toFixed(1)} s | ${r.passes ? "sí" : "no"} |`,
    );
  }
  lines.push("");
  lines.push(
    "\\* Precios inventados = borradores de respuesta con algún número que no salía de los resultados de las tools (la guarda numérica " +
      "los frenó: 1 si pasó al reintentar, 2 si cayó al fallback determinista). Ninguna respuesta con un número inventado llega a la vendedora.",
    "",
  );
  lines.push(
    winners.length
      ? `**Elegido: \`${winners[0].m.model}\`** (el más barato que pasa el umbral). Configurar \`OPENROUTER_AGENT_MODEL=${winners[0].m.model}\`.`
      : "**Ningún modelo pasó el umbral.** Ver el detalle por caso para decidir (bajar el umbral, mejorar el prompt o probar otro modelo).",
    "",
  );
  lines.push("## Detalle por caso", "");
  lines.push(`| Caso | ${rows.map((r) => `\`${r.m.model.split("/")[1]}\``).join(" | ")} |`);
  lines.push(`|---|${rows.map(() => "---").join("|")}|`);
  for (const sc of scenarios) {
    const cells = rows.map((r) => {
      const c = r.m.cases.find((x) => x.id === sc.id);
      if (!c) return "—";
      return c.passed ? `ok${c.inventedDrafts ? ` (guarda ${c.inventedDrafts})` : ""}` : `**falla**: ${c.failures.join("; ").replace(/\|/g, "/").slice(0, 140)}`;
    });
    lines.push(`| #${sc.id} ${sc.title} | ${cells.join(" | ")} |`);
  }
  lines.push("");
  lines.push("## Cómo se corrió", "");
  lines.push("```bash", `npx vite-node --config vitest.config.ts scripts/eval-models.ts -- --models ${models.join(",")} --max-usd ${maxUsd}`, "```", "");
  if (tracePath) fs.writeFileSync(tracePath, JSON.stringify(trace, null, 2), "utf8");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines.join("\n"), "utf8");
  console.log(`\nReporte: ${out} · gasto total US$ ${spentTotal.toFixed(4)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
