# Servidor MCP del Cotizador (Travel One) — Fase F4

Expone las capacidades reales del cotizador como **tools MCP** para **Claude Desktop**
(u otro cliente MCP). No duplica lógica: cada tool llama la **misma API HTTP** que usa
la web. Dos superficies, un cerebro determinista.

```
   Web UI  ─┐
            ├─► API HTTP (Next) ─► scoring + exploración + providers
Claude MCP ─┘
```

## Tools

| Tool | Qué hace | Endpoint que llama |
|---|---|---|
| `search_flights` | Vuelos reales (USD, escalas, duración, confirmed/estimated) | `POST /api/flights` |
| `explore_dates` | Mejor combinación salida×noches ("lo más barato en el mes") | `POST /api/flights/discovery` |
| `search_hotels` | Hoteles del destino/fechas con markup | `POST /api/hotels` |
| `score_options` | Ranking determinista: Cheapest / Best Value / Best Schedule / Best Overall | `POST /api/flights/score` |

Los precios y el ranking los calcula el **sistema determinista**; la IA de Claude solo
interpreta y explica. Ningún número lo inventa el MCP.

## Requisitos

- La app Next debe estar **corriendo** (`npm run dev`), por defecto en
  `http://localhost:3000`. Si corre en otro puerto, seteá `COTIZADOR_BASE_URL`.
- Node 18+ (usa `fetch` global).

## Probar local

```bash
npm run dev          # levanta la app (o npm run dev:all con sidecars)
npm run mcp          # levanta el server MCP (stdio) — para debug manual
```

## Configurar en Claude Desktop

Editá `claude_desktop_config.json` (en Windows:
`%APPDATA%\Claude\claude_desktop_config.json`) y agregá:

```json
{
  "mcpServers": {
    "cotizador-travelone": {
      "command": "node",
      "args": ["C:\\Users\\okmix\\Desktop\\Agencia de Viajes- Travel One\\Desarrollo\\Cotizador (rapido)\\mcp-server\\index.mjs"],
      "env": { "COTIZADOR_BASE_URL": "http://localhost:3000" }
    }
  }
}
```

Reiniciá Claude Desktop. Aparecerán las 4 tools. Ejemplo de uso:

> "Buscá vuelos EZE→MIA el 2026-11-14 y decime la mejor opción priorizando pocas escalas."

Claude usará `search_flights` → `score_options` y explicará el resultado con los datos reales.

## Notas

- El server escribe logs a **stderr** (stdout es solo el protocolo MCP).
- La instalación del SDK (`@modelcontextprotocol/sdk`) reporta 3 vulnerabilidades
  transitivas de severidad alta (deps del SDK). No se corrieron `audit fix --force`
  (rompe). Revisar antes de producción.
