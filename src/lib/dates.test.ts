import { describe, expect, it } from "vitest";
import { isoDateInTz, todayInAgencyTz } from "./dates";

describe("todayInAgencyTz", () => {
  it("a las 22:00 de Argentina sigue siendo el día argentino (UTC ya es mañana)", () => {
    // 22:00 ART (UTC-3) del 4-oct = 01:00 UTC del 5-oct.
    const now = new Date("2026-10-05T01:00:00Z");
    expect(now.toISOString().slice(0, 10)).toBe("2026-10-05");
    expect(todayInAgencyTz(now)).toBe("2026-10-04");
  });

  it("cambia de día a la medianoche argentina, no a la de UTC", () => {
    expect(todayInAgencyTz(new Date("2026-10-05T02:59:59Z"))).toBe("2026-10-04"); // 23:59:59 ART
    expect(todayInAgencyTz(new Date("2026-10-05T03:00:00Z"))).toBe("2026-10-05"); // 00:00 ART
  });

  it("de día coincide con UTC", () => {
    expect(todayInAgencyTz(new Date("2026-10-04T15:00:00Z"))).toBe("2026-10-04");
  });

  it("cruza bien fin de mes y de año", () => {
    expect(todayInAgencyTz(new Date("2027-01-01T01:30:00Z"))).toBe("2026-12-31");
  });

  it("isoDateInTz acepta otra zona", () => {
    expect(isoDateInTz(new Date("2026-10-05T01:00:00Z"), "UTC")).toBe("2026-10-05");
  });
});
