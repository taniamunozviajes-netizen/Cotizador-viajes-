/**
 * Red de seguridad de Ignav (la única fuente vendible): respuestas REALES del
 * sandbox grabadas el 2026-10-04 + el comportamiento observable del cliente
 * (resultados, códigos de error, cancelación). Tiene que dar lo mismo antes y
 * después de cualquier cambio de transporte.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ignavClient, parseIgnavResponse } from "../client";
import type { FlightSearchParams } from "../types";

const fixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", `${name}.json`), "utf8"));

const oneWay = fixture("ignav-one-way");
const roundTrip = fixture("ignav-round-trip");

const base: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-12-10",
  adults: 2,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: null,
  market: "US",
  currency: "USD",
};
const rtParams: FlightSearchParams = { ...base, returnDate: "2026-12-18" };

describe("parseIgnavResponse — fixtures reales", () => {
  it("one-way: mismo resultado que la línea base", () => {
    const out = parseIgnavResponse(oneWay, base);
    expect(out).toHaveLength(oneWay.itineraries.length);
    expect(out).toMatchSnapshot();
  });

  it("round-trip: mismo resultado que la línea base", () => {
    const out = parseIgnavResponse(roundTrip, rtParams);
    expect(out).toHaveLength(roundTrip.itineraries.length);
    expect(out).toMatchSnapshot();
  });

  it("ordena por precio y cada itinerario es vendible e identificable", () => {
    for (const out of [parseIgnavResponse(oneWay, base), parseIgnavResponse(roundTrip, rtParams)]) {
      const prices = out.map((r) => r.price);
      expect(prices).toEqual([...prices].sort((a, b) => a - b));
      for (const r of out) {
        expect(r.provider).toBe("ignav");
        expect(r.bookable).toBe(true);
        expect(r.price).toBeGreaterThan(0);
        expect(r.currency).toMatch(/^[A-Z]{3}$/);
        expect(r.ignavId).toBeTruthy();
        expect(r.outbound.segments.length).toBeGreaterThan(0);
        expect(r.outbound.segments[0].from).toBe("EZE");
        expect(r.outbound.segments.at(-1)!.to).toBe("MIA");
      }
    }
  });

  it("round-trip trae tramo de vuelta; one-way no", () => {
    expect(parseIgnavResponse(roundTrip, rtParams).every((r) => r.inbound)).toBe(true);
    expect(parseIgnavResponse(oneWay, base).every((r) => !r.inbound)).toBe(true);
  });
});

describe("ignavClient.search — comportamiento del transporte", () => {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

  beforeEach(() => {
    vi.stubEnv("IGNAV_USE_MOCK", "false");
    vi.stubEnv("IGNAV_ENV", "sandbox");
    vi.stubEnv("IGNAV_API_KEY", "test-key");
    vi.stubEnv("IGNAV_BASE_URL_SANDBOX", "https://ignav.test/api");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("round-trip: pega a /fares/round-trip con la key en X-Api-Key y devuelve lo que da el parser", async () => {
    const fetchFn = vi.fn(async () => json(roundTrip));
    vi.stubGlobal("fetch", fetchFn);
    const out = await ignavClient.search(rtParams);
    expect(out).toEqual(parseIgnavResponse(roundTrip, rtParams));

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ignav.test/api/fares/round-trip");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("x-api-key")).toBe("test-key");
    expect(JSON.parse(init.body as string)).toMatchObject({
      origin: "EZE",
      destination: "MIA",
      departure_date: "2026-12-10",
      return_date: "2026-12-18",
      adults: 2,
      market: "US",
    });
  });

  it("one-way: pega a /fares/one-way y no manda return_date", async () => {
    const fetchFn = vi.fn(async () => json(oneWay));
    vi.stubGlobal("fetch", fetchFn);
    const out = await ignavClient.search(base);
    expect(out).toEqual(parseIgnavResponse(oneWay, base));
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ignav.test/api/fares/one-way");
    expect(JSON.parse(init.body as string).return_date).toBeUndefined();
  });

  it("usa el código de error que manda Ignav en el cuerpo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: { code: "email_not_verified" } }, 403)));
    await expect(ignavClient.search(base)).rejects.toMatchObject({ code: "email_not_verified", status: 403 });
  });

  it("acepta el código en la raíz del cuerpo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: "invalid_api_key" }, 401)));
    await expect(ignavClient.search(base)).rejects.toMatchObject({ code: "invalid_api_key", status: 401 });
  });

  it("429 sin cuerpo legible es rate_limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("slow down", { status: 429 })));
    await expect(ignavClient.search(base)).rejects.toMatchObject({ code: "rate_limit", status: 429 });
  });

  it("sin key configurada falla antes de llamar", async () => {
    vi.stubEnv("IGNAV_API_KEY", "");
    const fetchFn = vi.fn();
    vi.stubGlobal("fetch", fetchFn);
    await expect(ignavClient.search(base)).rejects.toMatchObject({ code: "invalid_api_key" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("un 5xx se reintenta UNA vez (un reintento es otra búsqueda paga)", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response("boom", { status: 503 }))
      .mockResolvedValueOnce(json(oneWay));
    vi.stubGlobal("fetch", fetchFn);
    expect(await ignavClient.search(base)).toEqual(parseIgnavResponse(oneWay, base));
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("dos 5xx seguidos: falla con server_error, sin un tercer intento", async () => {
    const fetchFn = vi.fn(async () => new Response("boom", { status: 502 }));
    vi.stubGlobal("fetch", fetchFn);
    await expect(ignavClient.search(base)).rejects.toMatchObject({
      code: "server_error",
      providerId: "ignav",
      retryable: true,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("un 4xx no se reintenta", async () => {
    const fetchFn = vi.fn(async () => json({ error: { code: "bad_request" } }, 400));
    vi.stubGlobal("fetch", fetchFn);
    await expect(ignavClient.search(base)).rejects.toMatchObject({ code: "bad_request" });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("respuesta sin itinerarios = lista vacía (no error)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ itineraries: [] })));
    expect(await ignavClient.search(base)).toEqual([]);
  });
});
