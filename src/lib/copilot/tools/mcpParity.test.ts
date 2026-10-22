/**
 * Paridad entre las tools del agente (registry) y las del servidor MCP
 * (`mcp-server/index.mjs`). El MCP es un proceso Node aparte, en JS plano, que habla
 * HTTP con la app: importar el registry TS desde ahí obligaría a compilarlo o a
 * levantar un bundler. Lo más simple que garantiza "una sola definición" es este
 * test: las tools que comparten nombre llaman a la MISMA ruta (que es donde vive la
 * lógica), y donde los argumentos son por valor aceptan los mismos nombres.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TOOLS } from "./registry";

const source = readFileSync(path.resolve(__dirname, "../../../../mcp-server/index.mjs"), "utf8");

/** Bloques `server.registerTool("nombre", …)` del MCP: nombre, ruta y claves del input. */
function mcpTools() {
  const starts = [...source.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/g)];
  return starts.map((m, i) => {
    const block = source.slice(m.index, starts[i + 1]?.index ?? source.length);
    const schema = block.slice(block.indexOf("inputSchema"), block.indexOf("async (a)"));
    return {
      name: m[1],
      apiPath: block.match(/post\("([^"]+)"/)?.[1] ?? null,
      keys: [...schema.matchAll(/^\s{6}(\w+): z\./gm)].map((k) => k[1]),
    };
  });
}

/** Claves del objeto detrás de los `.refine()` de un schema. */
function shapeKeys(s: z.ZodTypeAny): string[] {
  let t: z.ZodTypeAny = s;
  while (t instanceof z.ZodEffects) t = t.innerType();
  return t instanceof z.ZodObject ? Object.keys(t.shape) : [];
}

/** Tools del MCP que el agente no expone (todavía), con el motivo. */
const MCP_ONLY: Record<string, string> = {
  search_hotels: "hoteles en el agente: Fase 5",
  score_options: "el agente rankea dentro de query_flights / compare_options con el mismo motor",
  parse_intent: "interpretar el pedido es trabajo del orquestador (Fase 3), no una tool",
};

/** Tools del agente que operan sobre su estado y no existen en el MCP. */
const AGENT_ONLY = ["get_state", "update_search", "query_flights", "compare_options"];

/** Tools del agente con ruta que el MCP todavía no expone (con el motivo). */
const AGENT_ONLY_API: Record<string, string> = {
  price_calendar: "calendario ITA + Google del copiloto; en el MCP, pendiente",
  confirm_bookable: "confirma por id del dataset (el MCP no tiene estado)",
};

/**
 * El agente referencia ofertas por id del dataset; el MCP (sin estado) recibe la oferta
 * entera. Mismo endpoint, distinto modo de pasar la oferta.
 */
const BY_ID = ["verify_price", "compare_markets", "compare_structures", "search_flights"];

describe("paridad registry ↔ servidor MCP", () => {
  const mcp = mcpTools();

  it("el parser encuentra las tools del MCP", () => {
    expect(mcp.length).toBeGreaterThanOrEqual(10);
  });

  it("toda tool del MCP existe en el agente con la misma ruta (o está exceptuada)", () => {
    for (const t of mcp) {
      if (MCP_ONLY[t.name]) continue;
      const agent = TOOLS.find((x) => x.name === t.name);
      expect(agent, `falta ${t.name} en el registry`).toBeDefined();
      expect(agent?.apiPath, t.name).toBe(t.apiPath);
    }
  });

  it("toda tool del agente con ruta existe en el MCP; las de estado están declaradas", () => {
    for (const t of TOOLS) {
      if (AGENT_ONLY.includes(t.name)) {
        expect(t.apiPath).toBeNull();
        continue;
      }
      if (AGENT_ONLY_API[t.name]) continue;
      expect(mcp.some((m) => m.name === t.name), `falta ${t.name} en el MCP`).toBe(true);
    }
  });

  it("donde los argumentos son por valor, el agente acepta todos los del MCP", () => {
    for (const t of mcp) {
      if (MCP_ONLY[t.name] || BY_ID.includes(t.name)) continue;
      const agent = TOOLS.find((x) => x.name === t.name);
      const keys = shapeKeys(agent!.input);
      for (const k of t.keys) expect(keys, `${t.name}.${k}`).toContain(k);
    }
  });
});
