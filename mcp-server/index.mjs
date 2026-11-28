#!/usr/bin/env node
/**
 * Servidor MCP del Cotizador (Travel One) — Fase F4.
 *
 * Expone las capacidades REALES del cotizador como tools para Claude Desktop
 * (u otro cliente MCP). NO duplica lógica: cada tool llama la MISMA API HTTP que
 * usa la web. "Dos superficies, un cerebro determinista":
 *
 *     Web UI  ─┐
 *              ├─► API HTTP ─► scoring + exploración + providers
 *  Claude MCP ─┘
 *
 * La app Next debe estar corriendo. Base URL: env COTIZADOR_BASE_URL
 * (default http://localhost:3000). Transporte: stdio.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE = process.env.COTIZADOR_BASE_URL || "http://localhost:3000";
const API_KEY = process.env.COTIZADOR_API_KEY || process.env.API_SECRET_KEY || "";

/** POST JSON a la API del cotizador; lanza con el mensaje de error amigable. */
async function post(path, body) {
  const headers = { "Content-Type": "application/json" };
  if (API_KEY) {
    headers["x-api-key"] = API_KEY;
  }
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status} en ${path}`);
  }
  return data;
}

const ok = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ content: [{ type: "text", text: `Error: ${e?.message || e}` }], isError: true });

/** Compacta un FlightResult a lo esencial (para no inundar el contexto). */
function compactFlight(r) {
  const stops = (r.outbound?.stops ?? 0) + (r.inbound?.stops ?? 0);
  const durationMinutes =
    (r.outbound?.durationMinutes ?? 0) + (r.inbound?.durationMinutes ?? 0) || null;
  const priceUsd =
    typeof r.priceUsd === "number"
      ? r.priceUsd
      : (r.currency === "USD" || !r.currency) && typeof r.price === "number"
        ? r.price
        : null;
  return {
    id: r.id,
    priceUsd,
    price: r.price,
    currency: r.currency || "USD",
    provider: r.provider,
    bookable: !!r.bookable,
    confidence: r.confidence ?? (r.bookable ? "confirmed" : "estimated"),
    stops,
    durationMinutes,
    requiresSelfTransfer: !!r.requiresSelfTransfer,
    outbound: r.outbound ?? null,
    inbound: r.inbound ?? null,
  };
}

const server = new McpServer({ name: "cotizador-travelone", version: "0.1.0" });

// ---- search_flights --------------------------------------------------------
server.registerTool(
  "search_flights",
  {
    title: "Buscar vuelos",
    description:
      "Busca vuelos reales (Ignav/LiteAPI vendibles + referencia). Devuelve precio en USD, escalas, duración y procedencia (confirmed/estimated). Los precios son del sistema, no inventados.",
    inputSchema: {
      origin: z.string().describe("IATA de origen, ej. EZE"),
      destination: z.string().describe("IATA de destino, ej. MIA"),
      departureDate: z.string().describe("Fecha de ida YYYY-MM-DD"),
      returnDate: z.string().optional().describe("Fecha de vuelta YYYY-MM-DD (omitir para one-way)"),
      adults: z.number().int().min(1).max(9).optional(),
      children: z.number().int().min(0).max(9).optional().describe("Menores (2-11 años)"),
      infantsInSeat: z.number().int().min(0).max(9).optional(),
      infantsOnLap: z.number().int().min(0).max(9).optional(),
      cabinClass: z.enum(["economy", "premium_economy", "business", "first"]).optional(),
      market: z.string().optional().describe("Punto de venta / mercado ISO-2 (ej. 'AR', 'US', 'ES'). Omitir para el default."),
    },
  },
  async (a) => {
    try {
      const body = {
        origins: [a.origin],
        destinations: [a.destination],
        departureDate: a.departureDate,
        returnDate: a.returnDate,
        adults: a.adults ?? 1,
        children: a.children ?? 0,
        infantsInSeat: a.infantsInSeat ?? 0,
        infantsOnLap: a.infantsOnLap ?? 0,
        cabinClass: a.cabinClass ?? "economy",
      };
      if (a.market) body.market = a.market;
      const data = await post("/api/flights", body);
      const flights = (data.results ?? []).map(compactFlight).slice(0, 30);
      return ok({
        baseCurrency: data.envelope?.baseCurrency ?? "USD",
        count: data.results?.length ?? 0,
        providers: (data.envelope?.perProviderStatus ?? []).map((p) => ({ id: p.id, health: p.health })),
        flights,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- explore_dates ---------------------------------------------------------
server.registerTool(
  "explore_dates",
  {
    title: "Explorar fechas (mes × noches)",
    description:
      "Barre una ventana de salida × rango de noches y devuelve la mejor combinación (la más barata y la de mejor relación). Ideal para 'lo más barato en octubre entre 7 y 10 noches'.",
    inputSchema: {
      origin: z.string(),
      destination: z.string(),
      startDate: z.string().describe("Primer día de la ventana YYYY-MM-DD"),
      windowDays: z.number().int().min(1).max(60).describe("Cuántos días de salida barrer"),
      nightsMin: z.number().int().min(1).max(60),
      nightsMax: z.number().int().min(1).max(60),
      adults: z.number().int().min(1).max(9).optional(),
      children: z.number().int().min(0).max(9).optional(),
      cabinClass: z.enum(["economy", "premium_economy", "business", "first"]).optional(),
      market: z.string().optional().describe("Punto de venta / mercado ISO-2 (ej. 'AR', 'US', 'ES'). Omitir para el default."),
    },
  },
  async (a) => {
    try {
      const body = {
        origin: a.origin,
        destination: a.destination,
        departureDate: a.startDate,
        startDate: a.startDate,
        windowDays: a.windowDays,
        nightsMin: a.nightsMin,
        nightsMax: a.nightsMax,
        adults: a.adults ?? 1,
        children: a.children ?? 0,
        cabinClass: a.cabinClass ?? "economy",
      };
      if (a.market) body.market = a.market;
      const data = await post("/api/flights/discovery", body);
      const cellsWithPrice = (data.cells ?? []).filter((c) => c.price !== null).length;
      return ok({
        source: data.source,
        currency: data.currency ?? "USD",
        cheapest: data.cheapest,
        bestValue: data.bestValue,
        cellsWithPrice,
        totalCells: data.cells?.length ?? 0,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- search_hotels ---------------------------------------------------------
server.registerTool(
  "search_hotels",
  {
    title: "Buscar hoteles",
    description: "Busca hoteles del destino y fechas (LiteAPI) con el markup de la agencia. Precios en la moneda de cotización.",
    inputSchema: {
      destination: z.string().describe("Ciudad destino, ej. Miami"),
      countryCode: z.string().length(2).describe("País ISO-2, ej. US"),
      checkIn: z.string().describe("YYYY-MM-DD"),
      checkOut: z.string().describe("YYYY-MM-DD"),
      guests: z.number().int().min(1).max(12).optional(),
      market: z.string().optional().describe("Punto de venta / mercado ISO-2 (ej. 'AR', 'US', 'ES'). Omitir para el default."),
    },
  },
  async (a) => {
    try {
      const body = {
        destination: a.destination,
        countryCode: a.countryCode,
        checkIn: a.checkIn,
        checkOut: a.checkOut,
        guests: a.guests ?? 2,
      };
      if (a.market) body.market = a.market;
      const data = await post("/api/hotels", body);
      const rates = (data.rates ?? data ?? []).slice?.(0, 30) ?? [];
      return ok({
        count: Array.isArray(data.rates) ? data.rates.length : rates.length,
        hotels: rates.map((h) => ({
          id: h.id,
          hotelName: h.hotelName,
          stars: h.stars ?? null,
          price: h.price?.gross ?? null,
          currency: h.price?.currency ?? null,
          roomName: h.roomName ?? null,
        })),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- score_options ---------------------------------------------------------
server.registerTool(
  "score_options",
  {
    title: "Rankear opciones (determinista, USD)",
    description:
      "Rankea candidatos (ya en USD) con el motor determinista: devuelve las 4 vistas nombradas Cheapest / Best Value / Best Schedule / Best Overall. Los pesos son porcentajes; las restricciones filtran. El cálculo es reproducible, no lo decide la IA.",
    inputSchema: {
      candidates: z
        .array(
          z.object({
            id: z.string(),
            priceUsd: z.number().optional().nullable(),
            price: z.number().optional(),
            durationMinutes: z.number().nullable().optional(),
            stops: z.number().int().min(0).optional(),
            overnight: z.boolean().optional(),
            selfTransfer: z.boolean().optional(),
            confidence: z.enum(["estimated", "confirmed"]).optional(),
          }).passthrough(),
        )
        .describe("Candidatos a rankear (usá los de search_flights: id, priceUsd, stops, durationMinutes)"),
      weights: z
        .object({
          price: z.number().optional(),
          duration: z.number().optional(),
          stops: z.number().optional(),
          schedule: z.number().optional(),
          hotel: z.number().optional(),
        })
        .optional()
        .describe("Pesos % (0-100). Omitir para el default de la agencia."),
      constraints: z
        .object({
          maxStops: z.number().nullable().optional(),
          maxLayoverHours: z.number().nullable().optional(),
          budgetUsdMax: z.number().nullable().optional(),
          noSelfTransfer: z.boolean().optional(),
          noOvernight: z.boolean().optional(),
        })
        .optional()
        .describe("Filtros duros (eliminan opciones)."),
    },
  },
  async (a) => {
    try {
      const data = await post("/api/flights/score", {
        candidates: a.candidates.map((c) => ({
          overnight: false,
          selfTransfer: false,
          ...c,
          priceUsd: c.priceUsd ?? c.price ?? 0,
          stops: c.stops ?? 0,
          durationMinutes: c.durationMinutes ?? null,
        })),
        weights: a.weights,
        constraints: a.constraints,
      });
      const pick = (p) =>
        p
          ? {
              id: p.candidate.id,
              priceUsd: p.candidate.priceUsd,
              deltaVsCheapestUsd: p.deltaVsCheapestUsd,
              stops: p.candidate.stops,
              durationMinutes: p.candidate.durationMinutes,
              premium: p.premium,
              overall: Math.round(p.overall * 1000) / 1000,
            }
          : null;
      return ok({
        consideredCount: data.consideredCount,
        filteredOutCount: data.filteredOutCount,
        cheapest: pick(data.cheapest),
        bestValue: pick(data.bestValue),
        bestSchedule: pick(data.bestSchedule),
        bestOverall: pick(data.bestOverall),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- parse_intent ----------------------------------------------------------
server.registerTool(
  "parse_intent",
  {
    title: "Interpretar pedido (intención de viaje)",
    description:
      "Convierte un pedido en lenguaje natural ('Córdoba a Madrid, 2 adultos, entre el 10 y 15 de octubre, 7 a 10 noches, barato sin escalas largas, ~USD 5000') en una intención estructurada: ruta (IATA), ventana de fechas, rango de noches, pasajeros + pesos/restricciones para el ranking. La IA solo interpreta; el humano confirma antes de buscar. Los IATA son propuestos y pueden requerir corrección.",
    inputSchema: {
      brief: z.string().describe("Pedido del cliente en lenguaje natural"),
    },
  },
  async (a) => {
    try {
      const data = await post("/api/ai/parse-intent", { brief: a.brief });
      return ok({
        source: data.source,
        intent: data.intent,
        weights: data.weights,
        constraints: data.constraints,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- run_research (Fase 2, no-streaming) -----------------------------------
server.registerTool(
  "run_research",
  {
    title: "Research a lo ancho (comparar destinos)",
    description:
      "Dado un objetivo (ruta multi-destino + ventana de fechas + rango de noches), corre el research determinista: busca cada destino (modo mes), prueba estrategias (ladder) y devuelve la comparación POR DESTINO + el campeón de cada uno, en USD y SOLO con precios confirmados (vendibles verificados). El motor rankea; la IA no fija precios. Variante no-streaming del bot.",
    inputSchema: {
      origins: z.array(z.string()).describe("IATA de origen, ej. ['EZE'] o ['EZE','AEP']"),
      destinations: z.array(z.string()).describe("IATA de destinos a comparar, ej. ['MAD','BCN','FCO']"),
      startDate: z.string().describe("Primer día de la ventana de salida YYYY-MM-DD"),
      windowDays: z.number().int().min(1).max(60).optional().describe("Días de la ventana (default 30)"),
      nightsMin: z.number().int().min(1).max(60).describe("Mínimo de noches del viaje"),
      nightsMax: z.number().int().min(1).max(60).describe("Máximo de noches del viaje"),
      adults: z.number().int().min(1).max(9).optional(),
      children: z.number().int().min(0).max(9).optional(),
      budgetUsdMax: z.number().min(0).optional().describe("Presupuesto máximo por pasajero en USD (filtro duro)"),
      market: z.string().optional().describe("Punto de venta / mercado ISO-2 (ej. 'AR', 'US', 'ES'). Omitir para el default."),
      altMarkets: z
        .array(z.string().length(2))
        .optional()
        .describe("Mercados alternativos a probar en el ladder (ISO-2). Cada uno cuesta llamadas: usar 1-2."),
    },
  },
  async (a) => {
    try {
      const intent = {
        route: { origins: a.origins, destinations: a.destinations },
        dateWindow: { start: a.startDate, windowDays: a.windowDays ?? 30 },
        nightsRange: { min: a.nightsMin, max: a.nightsMax },
        passengers: {
          adults: a.adults ?? 1,
          children: a.children ?? 0,
          infantsInSeat: 0,
          infantsOnLap: 0,
        },
        ...(typeof a.budgetUsdMax === "number"
          ? { preferences: { weights: undefined, constraints: { budgetUsdMax: a.budgetUsdMax } } }
          : {}),
      };
      const researchBody = { intent };
      if (a.market) researchBody.market = a.market;
      if (a.altMarkets?.length) researchBody.altMarkets = a.altMarkets;
      const data = await post("/api/quote/research", researchBody);
      // Compacta: campeones + resumen por destino (evita inundar el contexto).
      return ok({
        champions: (data.champions ?? []).map((c) => ({
          destination: c.destination,
          priceUsd: c.scored?.candidate?.priceUsd ?? null,
          stops: c.display?.stops ?? null,
          durationMinutes: c.display?.durationMinutes ?? null,
          departureDate: c.display?.departureDate ?? null,
          returnDate: c.display?.returnDate ?? null,
          origin: c.display?.origin ?? null,
        })),
        byDestination: (data.byDestination ?? []).map((d) => ({
          destination: d.destination,
          options: d.ranking?.consideredCount ?? 0,
          fromUsd: d.bestOverallUsd ?? null,
        })),
        destinationsConsidered: data.destinationsConsidered ?? 0,
        trace: data.trace,
        budgetSpent: data.budgetSpent,
        note: "Solo precios confirmados (vendibles). Modo mes; una búsqueda por destino.",
      });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- verify_price ----------------------------------------------------------
server.registerTool(
  "verify_price",
  {
    title: "Verificar si un precio sigue vendible",
    description:
      "Verifica si una oferta de vuelo encontrada antes sigue disponible y si cambió de precio (reporta deltaUsd). Devuelve status: confirmed | changed | gone | unverifiable. NUNCA vendas una tarifa sin verificar.",
    inputSchema: {
      offer: z
        .object({
          id: z.string(),
          provider: z.string(),
          price: z.number(),
          currency: z.string().optional().default("USD"),
          outbound: z.any().optional().nullable(),
          inbound: z.any().optional().nullable(),
        })
        .passthrough()
        .describe("La oferta de vuelo completa a verificar"),
      pax: z
        .object({
          adults: z.number().int().min(1).default(1),
          children: z.number().int().min(0).default(0),
          infantsInSeat: z.number().int().min(0).default(0),
          infantsOnLap: z.number().int().min(0).default(0),
        })
        .default({ adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 }),
      market: z.string().optional().describe("Mercado (ISO-2) contra el cual verificar (ej. 'AR', 'ES')"),
    },
  },
  async (a) => {
    try {
      const data = await post("/api/flights/verify", {
        offer: a.offer,
        pax: a.pax,
        market: a.market,
      });
      return ok(data.outcome);
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- compare_markets -------------------------------------------------------
server.registerTool(
  "compare_markets",
  {
    title: "Comparar mercados de venta (multi-POS)",
    description:
      "Recibe una oferta de vuelo (el campeón) y la re-cotiza en varios mercados o puntos de venta (POS), devolviendo la comparación normalizada a USD y qué precios están verificados (status: confirmed). IMPORTANTE: Un precio de otro mercado que NO esté verificado es solo de REFERENCIA y NO es vendible. La tool devuelve esa distinción (kind: sellable vs reference); nunca hay que presentarlo como precio de venta.",
    inputSchema: {
      // ponytail: passthrough en offer como en verify_price; tipar fino si el schema del MCP diverge.
      offer: z
        .object({
          id: z.string(),
          provider: z.string(),
          price: z.number(),
          currency: z.string().optional().default("USD"),
          outbound: z.any().optional().nullable(),
          inbound: z.any().optional().nullable(),
        })
        .passthrough()
        .describe("La oferta de vuelo (FlightResult campeón) a re-cotizar"),
      pax: z
        .object({
          adults: z.number().int().min(1).default(1),
          children: z.number().int().min(0).default(0),
          infantsInSeat: z.number().int().min(0).default(0),
          infantsOnLap: z.number().int().min(0).default(0),
        })
        .default({ adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 })
        .describe("Pasajeros para la re-cotización"),
      markets: z
        .array(z.string().length(2))
        .optional()
        .describe("Array opcional de códigos de país ISO-2 (ej. ['US', 'ES']). Si no viene, el servidor elige los prioritarios."),
      requestId: z.string().optional().describe("ID de correlación para trazabilidad"),
    },
  },
  async (a) => {
    try {
      const body = {
        offer: a.offer,
        pax: a.pax,
      };
      if (a.markets) body.markets = a.markets;
      if (a.requestId) body.requestId = a.requestId;
      const data = await post("/api/flights/compare-markets", body);
      return ok(data.result ?? data);
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- compare_structures ----------------------------------------------------
server.registerTool(
  "compare_structures",
  {
    title: "Comparar formas de armar el mismo viaje",
    description:
      "Compara el ida y vuelta contra la combinación de dos one-way (a veces sale menos). " +
      "Devuelve, por cada forma: precio total, condiciones COMBINADAS (equipaje = el del tramo más restrictivo, nunca el promedio), " +
      "riesgos y si es vendible. " +
      "REGLAS al presentar: la combinación son DOS TICKETS separados — si se demora la ida, la aerolínea de la vuelta no se hace cargo. " +
      "Mostrala SIEMPRE junto al ida y vuelta, con el ahorro explícito y los riesgos a la vista, nunca sola ni como recomendación automática. " +
      "Una estructura con sellable:false tiene algún tramo sin verificar: es orientativa, no se cotiza.",
    inputSchema: {
      roundTrip: z
        .object({
          id: z.string(),
          provider: z.string(),
          price: z.number(),
          currency: z.string().optional().default("USD"),
          outbound: z.any().optional().nullable(),
          inbound: z.any().optional().nullable(),
        })
        .passthrough()
        .optional()
        .describe("El ida y vuelta de referencia (contra el que se mide el ahorro)"),
      outbounds: z.array(z.any()).max(50).default([]).describe("Candidatos de solo ida"),
      inbounds: z.array(z.any()).max(50).default([]).describe("Candidatos de solo vuelta"),
      verifiedIds: z
        .array(z.string())
        .max(200)
        .optional()
        .describe("Ids de ofertas ya verificadas. Lo que no esté acá NO es vendible."),
      minSavingUsd: z
        .number()
        .min(0)
        .optional()
        .describe("Ahorro mínimo en USD para proponer la combinación (default 30)"),
    },
  },
  async (a) => {
    try {
      const body = {
        outbounds: a.outbounds ?? [],
        inbounds: a.inbounds ?? [],
      };
      if (a.roundTrip) body.roundTrip = a.roundTrip;
      if (a.verifiedIds?.length) body.verifiedIds = a.verifiedIds;
      if (typeof a.minSavingUsd === "number") body.minSavingUsd = a.minSavingUsd;
      const data = await post("/api/flights/compare-structures", body);
      return ok(data);
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- price_context ---------------------------------------------------------
server.registerTool(
  "price_context",
  {
    title: "Contexto histórico de precio",
    description:
      "Contextualiza un precio en USD para una ruta contra el histórico de cotizaciones observadas. " +
      "Devuelve percentil dentro del histórico, mediana, mínimo, máximo, tendencia (up/down/flat/unknown) y tamaño de muestra (sampleSize). " +
      "REGLAS CRÍTICAS DE INTERPRETACIÓN: " +
      "1. Si source es 'none', NO hay datos suficientes: informale al usuario con honestidad que no hay histórico para esta ruta, NUNCA inventes una estimación ni asumas un veredicto. " +
      "2. Si kind es 'dato', proviene de una medición real propia; si fuera 'inferencia', provendría de un modelo o tercero: son naturalezas distintas y no deben comunicarse igual. " +
      "3. Citá SIEMPRE el tamaño de muestra (sampleSize) junto al percentil (un percentil calculado sobre 9 observaciones no ofrece la misma confianza estadística que uno sobre 900).",
    inputSchema: {
      origin: z.string().length(3).describe("Código IATA de origen (3 letras, ej. 'EZE')"),
      destination: z.string().length(3).describe("Código IATA de destino (3 letras, ej. 'MAD')"),
      priceUsd: z.number().positive().describe("Precio a evaluar en USD"),
      departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Fecha de salida (YYYY-MM-DD) opcional"),
      lookbackDays: z.number().int().min(1).max(365).optional().describe("Ventana temporal de días hacia atrás a consultar (1-365, default 90)"),
      minPoints: z.number().int().min(1).max(100).optional().describe("Mínimo de observaciones requeridas para construir contexto (1-100, default 8)"),
    },
  },
  async (a) => {
    try {
      const body = {
        origin: a.origin,
        destination: a.destination,
        priceUsd: a.priceUsd,
      };
      if (a.departureDate) body.departureDate = a.departureDate;
      if (typeof a.lookbackDays === "number") body.lookbackDays = a.lookbackDays;
      if (typeof a.minPoints === "number") body.minPoints = a.minPoints;
      const data = await post("/api/flights/price-context", body);
      return ok(data.context ?? data);
    } catch (e) {
      return fail(e);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
// Log a stderr (no interfiere con el protocolo por stdout).
console.error(`[cotizador-mcp] listo. Base=${BASE}`);
