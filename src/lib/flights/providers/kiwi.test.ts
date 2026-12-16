import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildKiwiSearchArgs,
  extractKiwiPayload,
  isoToKiwiDate,
  kiwiProvider,
  mapKiwiItems,
  parseMcpResponseText,
} from "./kiwi";
import type { FlightSearchParams } from "../types";

const baseParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2027-01-15",
  returnDate: "2027-01-22",
  adults: 2,
  children: 1,
  infantsInSeat: 0,
  infantsOnLap: 1,
  cabinClass: "economy",
  maxStops: 1,
  maxPrice: 1200,
  allowSelfTransfer: false,
  market: "US",
  currency: "USD",
};

const sampleStructured = {
  query: "EZE → MIA on 15/01/2027, returning 22/01/2027",
  currency: "USD",
  resultsCount: 2,
  itineraries: [
    {
      id: "expensive-1",
      tripType: "return",
      price: 950,
      bookingUrl: "https://kiwi.com/u/exp",
      baggage: { personalItem: 1, cabinBag: 1, checkedBag: 1 },
      outbound: {
        durationSeconds: 32400,
        stops: 0,
        cabinClass: "Economy",
        segments: [
          {
            from: "EZE",
            to: "MIA",
            departureTime: "2027-01-15T22:00:00",
            arrivalTime: "2027-01-16T06:00:00",
            durationSeconds: 32400,
            carrier: "AA",
            carrierName: "American Airlines",
            flightNumber: "AA900",
          },
        ],
      },
      inbound: {
        durationSeconds: 33000,
        stops: 0,
        cabinClass: "Economy",
        segments: [
          {
            from: "MIA",
            to: "EZE",
            departureTime: "2027-01-22T21:00:00",
            arrivalTime: "2027-01-23T07:10:00",
            durationSeconds: 33000,
            carrier: "AA",
            carrierName: "American Airlines",
            flightNumber: "AA909",
          },
        ],
      },
    },
    {
      id: "cheap-1",
      tripType: "return",
      price: 680,
      bookingUrl: "https://kiwi.com/u/cheap",
      baggage: { personalItem: 1, cabinBag: 0, checkedBag: 0 },
      outbound: {
        durationSeconds: 45000,
        stops: 1,
        cabinClass: "Economy",
        segments: [
          {
            from: "EZE",
            to: "PTY",
            departureTime: "2027-01-15T04:00:00",
            arrivalTime: "2027-01-15T10:00:00",
            durationSeconds: 21600,
            carrier: "CM",
            carrierName: "Copa Airlines",
            flightNumber: "CM278",
          },
          {
            from: "PTY",
            to: "MIA",
            departureTime: "2027-01-15T12:00:00",
            arrivalTime: "2027-01-15T15:30:00",
            durationSeconds: 12600,
            carrier: "CM",
            carrierName: "Copa Airlines",
            flightNumber: "CM432",
          },
        ],
      },
      inbound: null,
    },
  ],
  error: null,
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("kiwi helpers", () => {
  it("convierte fechas ISO a DD/MM/YYYY", () => {
    expect(isoToKiwiDate("2027-01-15")).toBe("15/01/2027");
    expect(isoToKiwiDate("2027-12-03T10:00:00")).toBe("03/12/2027");
  });

  it("arma argumentos completos para search-flight", () => {
    const args = buildKiwiSearchArgs(baseParams, "es");
    expect(args).toEqual({
      flyFrom: "EZE",
      flyTo: "MIA",
      departureDate: "15/01/2027",
      returnDate: "22/01/2027",
      adults: 2,
      children: 1,
      infants: 1,
      cabinClass: "M",
      currency: "USD",
      locale: "es",
      allow_self_transfer: false,
      sort: "price",
      max_sector_stopovers: 1,
      price_to: 1200,
    });
  });

  it("omite returnDate y opcionales cuando no aplican", () => {
    const args = buildKiwiSearchArgs({
      ...baseParams,
      returnDate: undefined,
      maxStops: null,
      maxPrice: null,
      cabinClass: "business",
      allowSelfTransfer: undefined,
    });
    expect(args.returnDate).toBeUndefined();
    expect(args.max_sector_stopovers).toBeUndefined();
    expect(args.price_to).toBeUndefined();
    expect(args.cabinClass).toBe("C");
    expect(args.allow_self_transfer).toBe(true);
  });

  it("parsea respuestas SSE y JSON de MCP Streamable HTTP", () => {
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"ok":true}}}\n\n';
    expect(parseMcpResponseText(sse, "text/event-stream")).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { structuredContent: { ok: true } },
    });

    const json = '{"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"ok":true}}}';
    expect(parseMcpResponseText(json, "application/json")).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { structuredContent: { ok: true } },
    });
  });

  it("extrae payload desde structuredContent o content[].text", () => {
    expect(extractKiwiPayload({ result: { structuredContent: { itineraries: [] } } })).toEqual({
      itineraries: [],
    });
    expect(
      extractKiwiPayload({
        result: { content: [{ type: "text", text: JSON.stringify({ itineraries: [1] }) }] },
      }),
    ).toEqual({ itineraries: [1] });
    expect(() =>
      extractKiwiPayload({ result: { structuredContent: { error: "Something went wrong." } } }),
    ).toThrow(/Kiwi MCP error/);
  });

  it("normaliza itinerarios, ordena por precio y limpia prefijo de vuelo", () => {
    const res = mapKiwiItems(sampleStructured, baseParams);
    expect(res).toHaveLength(2);
    expect(res[0].price).toBe(680);
    expect(res[0].id).toBe("kiwi-cheap-1");
    expect(res[0].provider).toBe("kiwi");
    expect(res[0].bookable).toBe(false);
    expect(res[0].bookingUrl).toBe("https://kiwi.com/u/cheap");
    expect(res[0].outbound.stops).toBe(1);
    expect(res[0].outbound.segments[0].flightNumber).toBe("278");
    expect(res[0].outbound.segments[0].durationMinutes).toBe(360);
    expect(res[0].bags).toEqual({ carryOn: 0, checked: 0 });

    expect(res[1].price).toBe(950);
    expect(res[1].inbound).not.toBeNull();
    expect(res[1].outbound.segments[0].flightNumber).toBe("900");
    expect(res[1].bags).toEqual({ carryOn: 1, checked: 1 });
  });
});

describe("kiwiProvider.search", () => {
  it("ejecuta handshake MCP y mapea respuesta SSE en vivo", async () => {
    vi.stubEnv("KIWI_USE_MOCK", "false");
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
      if (body.method === "initialize") {
        return new Response(
          'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream", "mcp-session-id": "sess-1" } },
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      expect((init?.headers as Record<string, string>)["mcp-session-id"]).toBe("sess-1");
      return new Response(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          result: { structuredContent: sampleStructured },
        })}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const results = await kiwiProvider.search(baseParams);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(results).toHaveLength(2);
    expect(results[0].provider).toBe("kiwi");
    expect(results[0].price).toBe(680);
  });

  it("reintenta una vez ante error transitorio de Kiwi MCP", async () => {
    vi.stubEnv("KIWI_USE_MOCK", "false");
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
      if (body.method !== "tools/call") {
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }
      calls++;
      const sc =
        calls === 1
          ? { resultsCount: 0, itineraries: [], error: "Something went wrong." }
          : sampleStructured;
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 2, result: { structuredContent: sc } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const results = await kiwiProvider.search(baseParams);
    expect(calls).toBe(2);
    expect(results).toHaveLength(2);
  });
});
