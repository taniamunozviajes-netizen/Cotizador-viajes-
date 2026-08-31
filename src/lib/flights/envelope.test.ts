import { afterEach, describe, expect, it } from "vitest";
import { buildEnvelope } from "./envelope";
import { recordProviderCall, resetMetrics } from "./metrics";

afterEach(() => resetMetrics());

describe("buildEnvelope", () => {
  it("arma meta uniforme: shape, base USD, fetchedAt ISO", () => {
    const now = Date.parse("2026-08-30T12:00:00.000Z");
    const e = buildEnvelope("discovery", ["ignav"], now);
    expect(e.shape).toBe("discovery");
    expect(e.baseCurrency).toBe("USD");
    expect(e.fetchedAt).toBe("2026-08-30T12:00:00.000Z");
  });

  it("incluye el estado por proveedor (semáforo desde métricas)", () => {
    recordProviderCall("ignav", "ok", 120);
    const e = buildEnvelope("search", ["ignav"]);
    const ignav = e.perProviderStatus.find((p) => p.id === "ignav");
    expect(ignav?.health).toBe("green");
    expect(ignav?.lastStatus).toBe("ok");
  });

  it("deduplica providerIds preservando orden", () => {
    const e = buildEnvelope("matrix", ["ignav", "itamx", "ignav"]);
    expect(e.perProviderStatus.map((p) => p.id)).toEqual(["ignav", "itamx"]);
  });
});
