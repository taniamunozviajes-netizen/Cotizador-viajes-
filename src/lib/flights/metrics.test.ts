import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CIRCUIT_COOLDOWN_MS,
  EMPTY_THRESHOLD,
  FAILURE_THRESHOLD,
  isCircuitOpen,
  providerMetric,
  recordProviderCall,
  resetMetrics,
} from "./metrics";

afterEach(() => resetMetrics());

describe("metrics — registro y promedios", () => {
  it("acumula llamadas, éxito y latencia media", () => {
    recordProviderCall("gflights", "ok", 100, null, 1000);
    recordProviderCall("gflights", "empty", 300, null, 2000);

    const m = providerMetric("gflights", 3000);
    expect(m.calls).toBe(2);
    expect(m.ok).toBe(2); // ok y empty cuentan como sanos
    expect(m.failed).toBe(0);
    expect(m.successRate).toBe(1);
    expect(m.avgLatencyMs).toBe(200);
    expect(m.lastStatus).toBe("empty");
    expect(m.health).toBe("green");
  });

  it("un proveedor sin llamadas es 'unknown'", () => {
    expect(providerMetric("nadie").health).toBe("unknown");
    expect(providerMetric("nadie").successRate).toBeNull();
  });

  it("'skipped' no cuenta como llamada real", () => {
    recordProviderCall("itamx", "skipped", null);
    expect(providerMetric("itamx").calls).toBe(0);
    expect(providerMetric("itamx").lastStatus).toBe("skipped");
  });
});

describe("metrics — circuit breaker", () => {
  it("abre el circuito tras FAILURE_THRESHOLD fallos seguidos", () => {
    const t = 10_000;
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      recordProviderCall("apify-gflights", "error", 50, "boom", t + i);
    }
    expect(isCircuitOpen("apify-gflights", t + FAILURE_THRESHOLD)).toBe(true);
    const m = providerMetric("apify-gflights", t + FAILURE_THRESHOLD);
    expect(m.health).toBe("red");
    expect(m.circuitCooldownMs).toBeGreaterThan(0);
  });

  it("el circuito se cierra pasado el cooldown", () => {
    const t = 10_000;
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      recordProviderCall("itamx", "timeout", 80_000, "slow", t + i);
    }
    expect(isCircuitOpen("itamx", t + 100)).toBe(true);
    // El último fallo fue en t+(THRESHOLD-1); el cooldown vence recién después.
    expect(isCircuitOpen("itamx", t + FAILURE_THRESHOLD + CIRCUIT_COOLDOWN_MS)).toBe(false);
  });

  it("un éxito resetea los fallos consecutivos y cierra el circuito", () => {
    const t = 10_000;
    recordProviderCall("gflights", "error", 50, "x", t);
    recordProviderCall("gflights", "error", 50, "x", t + 1);
    recordProviderCall("gflights", "ok", 120, null, t + 2); // se recupera
    recordProviderCall("gflights", "error", 50, "x", t + 3);
    // Solo 1 fallo consecutivo tras el ok: circuito NO abierto.
    expect(isCircuitOpen("gflights", t + 4)).toBe(false);
    expect(providerMetric("gflights", t + 4).health).toBe("yellow");
  });

  it("empty persistente (EMPTY_THRESHOLD veces) abre el circuito", () => {
    const t = 10_000;
    for (let i = 0; i < 5; i++) {
      recordProviderCall("gflights", "empty", 150, null, t + i);
    }
    expect(isCircuitOpen("gflights", t + 5)).toBe(true);
    const m = providerMetric("gflights", t + 5);
    expect(m.health).toBe("red");
    expect(m.circuitCooldownMs).toBeGreaterThan(0);
  });
});

describe("breaker — vacíos y última falla (F2)", () => {
  beforeEach(() => resetMetrics());

  it("en un reservable, una racha de vacíos NO abre el circuito", () => {
    for (let i = 0; i < EMPTY_THRESHOLD + 3; i++) {
      recordProviderCall("ignav", "empty", 100, null, 1000 + i, { emptyOpensCircuit: false });
    }
    expect(isCircuitOpen("ignav", 2000)).toBe(false);
    expect(providerMetric("ignav", 2000).health).toBe("green");
  });

  it("en una fuente de referencia, los vacíos siguen abriendo el circuito (default)", () => {
    for (let i = 0; i < EMPTY_THRESHOLD; i++) recordProviderCall("gflights", "empty", 100, null, 1000 + i);
    expect(isCircuitOpen("gflights", 2000)).toBe(true);
  });

  it("los fallos reales abren el circuito de un reservable igual que antes", () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      recordProviderCall("ignav", "error", 100, "boom", 1000 + i, { emptyOpensCircuit: false });
    }
    expect(isCircuitOpen("ignav", 2000)).toBe(true);
  });

  it("la última falla real queda visible aunque después haya llamadas exitosas", () => {
    recordProviderCall("ignav", "timeout", 28_000, "timeout", 5000);
    recordProviderCall("ignav", "ok", 900, null, 6000);
    const view = providerMetric("ignav", 7000);
    expect(view.lastError).toBeNull(); // el campo viejo se limpia con el ok
    expect(view.lastFailure).toEqual({ status: "timeout", error: "timeout", at: 5000 });
  });

  it("sin fallas, lastFailure es null", () => {
    recordProviderCall("ignav", "ok", 900, null, 6000);
    expect(providerMetric("ignav", 7000).lastFailure).toBeNull();
  });
});
