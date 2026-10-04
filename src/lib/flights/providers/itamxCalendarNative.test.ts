import { afterEach, describe, expect, it, vi } from "vitest";
import { itamxCalendarNative } from "./itamxCalendar";
import type { FlightSearchParams } from "../types";

const params: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2026-10-13",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

function stubFetch(body: unknown, ok = true, status = 200) {
  const fn = vi.fn(async () => ({
    ok,
    status,
    json: async () => body,
  })) as unknown as typeof fetch;
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("itamxCalendarNative", () => {
  it("mapea las filas del calendario nativo a DiscoveryPriceRow (source=itamx)", async () => {
    const fetchFn = stubFetch({
      rows: [
        { departureDate: "2026-10-22", nights: 7, price: 838, currency: "USD", overnight: true },
        { departureDate: "2026-10-31", nights: 10, price: 838, currency: "USD", overnight: false },
        { departureDate: "2026-11-02", nights: 8, price: 933, currency: "USD" },
      ],
      count: 3,
    });

    const rows = await itamxCalendarNative(params, "2026-10-13", 30, [7, 8, 9, 10]);

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      departureDate: "2026-10-22",
      nights: 7,
      price: 838,
      currency: "USD",
      overnight: true,
      source: "itamx",
    });
    // el precio sin moneda hereda la de params
    expect(rows[2].currency).toBe("USD");

    // se manda 1 sola llamada al endpoint nativo con el rango de noches correcto
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = vi.mocked(fetchFn).mock.calls[0][1];
    const sent = JSON.parse((init as RequestInit).body as string);
    expect(sent.nightsMin).toBe(7);
    expect(sent.nightsMax).toBe(10);
    expect(sent.startDate).toBe("2026-10-13");
    // viajan TODOS los pasajeros (antes solo adultos): el sidecar devuelve el total del grupo
    expect(sent).toMatchObject({
      adults: params.adults,
      children: params.children,
      infantsInSeat: params.infantsInSeat,
      infantsOnLap: params.infantsOnLap,
    });
  });

  it("descarta filas sin precio o sin fecha", async () => {
    stubFetch({
      rows: [
        { departureDate: "2026-10-22", nights: 7, price: 0, currency: "USD" },
        { departureDate: "", nights: 8, price: 500, currency: "USD" },
        { departureDate: "2026-10-25", nights: 9, price: 700, currency: "USD" },
      ],
    });
    const rows = await itamxCalendarNative(params, "2026-10-13", 30, [7, 8, 9]);
    expect(rows).toHaveLength(1);
    expect(rows[0].departureDate).toBe("2026-10-25");
  });

  it("lanza si el sidecar devuelve error (para que el llamador caiga al sweep viejo)", async () => {
    stubFetch({ rows: [], error: "matrix down" });
    await expect(itamxCalendarNative(params, "2026-10-13", 30, [7])).rejects.toThrow();
  });
});
