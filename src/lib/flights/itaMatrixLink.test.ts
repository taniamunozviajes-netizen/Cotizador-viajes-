import { describe, expect, it } from "vitest";
import { itaMatrixSearch, itaMatrixUrl } from "./itaMatrixLink";

const decode = (url: string) =>
  JSON.parse(Buffer.from(decodeURIComponent(url.split("search=")[1]), "base64").toString("utf8"));

describe("itaMatrixUrl", () => {
  const base = { origin: "eze", destination: "mia", departureDate: "2026-12-10", returnDate: "2026-12-18", adults: 2 };

  it("arma el link de ida y vuelta con los mismos parámetros", () => {
    const url = itaMatrixUrl(base);
    expect(url.startsWith("https://matrix.itasoftware.com/flights?search=")).toBe(true);
    const j = decode(url);
    expect(j.type).toBe("round-trip");
    expect(j.slices[0].origin).toEqual(["EZE"]);
    expect(j.slices[0].dest).toEqual(["MIA"]);
    expect(j.slices[0].dates).toMatchObject({
      departureDate: "2026-12-10",
      returnDate: "2026-12-18",
      searchDateType: "specific",
    });
    expect(j.pax).toEqual({ adults: "2" });
    expect(j.options).toMatchObject({ cabin: "COACH", stops: "-1" });
  });

  it("solo ida: sin fecha de vuelta", () => {
    const j = itaMatrixSearch({ ...base, returnDate: null });
    expect(j.type).toBe("one-way");
    expect((j.slices as Array<{ dates: Record<string, unknown> }>)[0].dates.returnDate).toBeUndefined();
  });

  it("traduce cabina y tope de escalas", () => {
    const j = itaMatrixSearch({ ...base, cabinClass: "business", maxStops: 0 }) as { options: Record<string, string> };
    expect(j.options.cabin).toBe("BUSINESS");
    expect(j.options.stops).toBe("0");
    const capped = itaMatrixSearch({ ...base, maxStops: 5 }) as { options: Record<string, string> };
    expect(capped.options.stops).toBe("2");
  });

  it("el parámetro va escapado y se puede decodificar", () => {
    const url = itaMatrixUrl(base);
    expect(url.split("search=")[1]).not.toMatch(/[+/=]/);
    expect(() => decode(url)).not.toThrow();
  });
});
