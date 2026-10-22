import { describe, expect, it } from "vitest";
import { bookableTwins, deltaLabel, marketReferences } from "./marketReference";
import { itemFromFlight } from "@/lib/quote/v2/items";
import type { FlightResult } from "./types";

function flight(id: string, provider: string, bookable: boolean, priceUsd: number, flightNumber = "908"): FlightResult {
  return {
    id,
    provider,
    bookable,
    ignavId: "",
    price: priceUsd,
    priceUsd,
    currency: "USD",
    fetchedAt: "2030-01-01T00:00:00.000Z",
    outbound: {
      carrier: "AA",
      durationMinutes: 545,
      stops: 0,
      segments: [
        { from: "EZE", to: "MIA", departsAt: "2030-03-10T22:10:00", arrivesAt: "2030-03-11T06:45:00", carrier: "AA", flightNumber },
      ],
    },
    inbound: null,
    bookingUrl: "",
  } as unknown as FlightResult;
}

describe("marketReferences", () => {
  it("empareja el vendible con la referencia más barata del MISMO itinerario", () => {
    const refs = marketReferences([
      flight("s1", "ignav", true, 1040),
      flight("r1", "gflights", false, 1000),
      flight("r2", "itamx", false, 980),
      flight("r3", "itamx", false, 700, "999"), // otro vuelo: no cuenta
    ]);
    expect(refs.get("s1")).toMatchObject({ priceUsd: 980, provider: "itamx" });
    expect(refs.get("s1")!.delta).toBeCloseTo(60 / 980, 6);
    expect(refs.has("r1")).toBe(false);
  });

  it("sin par en las fuentes de referencia, no inventa una", () => {
    expect(marketReferences([flight("s1", "ignav", true, 1040), flight("r3", "itamx", false, 700, "999")]).size).toBe(0);
  });

  it("deltaLabel", () => {
    expect(deltaLabel(0.042)).toBe("+4,2 %");
    expect(deltaLabel(-0.03)).toBe("−3 %");
    expect(deltaLabel(0)).toBe("igual");
  });
});

describe("itemFromFlight — la referencia viaja con el ítem", () => {
  const pax = { adults: 1, children: 0, infantsInSeat: 0, infantsOnLap: 0 };

  it("guarda la referencia de mercado que se le pasa", () => {
    const item = itemFromFlight(flight("s1", "ignav", true, 1040), {
      pax,
      optionMarkup: 15,
      reference: { usd: 980, source: "itamx", at: "2030-01-01T00:00:00.000Z" },
    });
    expect(item.reference).toEqual({ usd: 980, source: "itamx", at: "2030-01-01T00:00:00.000Z" });
  });

  it("sin referencia, el ítem no la inventa", () => {
    expect(itemFromFlight(flight("s1", "ignav", true, 1040), { pax, optionMarkup: 15 }).reference).toBeUndefined();
  });
});

describe("bookableTwins", () => {
  it("cada referencia con la tarifa reservable más barata del mismo itinerario", () => {
    const twins = bookableTwins([
      flight("ita-1", "itamx", false, 900),
      flight("ig-1", "ignav", true, 990),
      flight("ig-2", "ignav", true, 980),
      flight("ita-2", "itamx", false, 700, "100"),
    ]);
    expect(twins.get("ita-1")).toMatchObject({ id: "ig-2", provider: "ignav", priceUsd: 980 });
    expect(twins.has("ita-2")).toBe(false);
    expect(twins.has("ig-1")).toBe(false);
  });
});
