import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDepartureRange, buildDepartureWindow } from "./discovery";

describe("grilla a las 22:00 de Argentina", () => {
  afterEach(() => vi.useRealTimers());

  it("la fecha de hoy no se descarta como pasada", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-05T01:00:00Z")); // 22:00 ART del 4-oct
    expect(buildDepartureRange("2026-10-04", 3)).toEqual(["2026-10-04", "2026-10-05", "2026-10-06"]);
    expect(buildDepartureWindow("2026-10-04", 1)).toEqual(["2026-10-04", "2026-10-05"]);
  });
});
