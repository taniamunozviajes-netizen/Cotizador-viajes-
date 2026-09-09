import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMetricsStore } from "./researchMetrics";
import type { DirectorMetric } from "./researchDirector";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "metrics-test-"));
  file = path.join(dir, "research.jsonl");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function metric(over: Partial<DirectorMetric> = {}): DirectorMetric {
  return {
    directed: false,
    leversRun: ["baseline"],
    movesRun: 2,
    callsSpent: 16,
    elapsedMs: 3000,
    bestUsdTotal: 1600,
    directedMovesToBest: 2,
    deterministicMovesToBest: 2,
    stoppedBy: "plateau",
    ...over,
  };
}

describe("researchMetrics store", () => {
  it("registra y relee líneas", () => {
    const store = createMetricsStore(file);
    store.record(metric({ directed: true }));
    store.record(metric({ directed: false }));
    const rows = store.read();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveProperty("at");
    expect(rows[0].directed).toBe(true);
  });

  it("resume directed vs. determinista", () => {
    const store = createMetricsStore(file);
    store.record(metric({ directed: true, directedMovesToBest: 1, callsSpent: 24 }));
    store.record(metric({ directed: true, directedMovesToBest: 3, callsSpent: 16 }));
    store.record(metric({ directed: false, deterministicMovesToBest: 4, callsSpent: 20 }));
    const s = store.summary();
    expect(s.total).toBe(3);
    expect(s.directed.runs).toBe(2);
    expect(s.directed.avgMovesToBest).toBe(2); // (1+3)/2
    expect(s.deterministic.runs).toBe(1);
    expect(s.deterministic.avgMovesToBest).toBe(4);
  });

  it("archivo inexistente → lista vacía y summary en cero", () => {
    const store = createMetricsStore(path.join(dir, "no-existe.jsonl"));
    expect(store.read()).toEqual([]);
    expect(store.summary().total).toBe(0);
  });
});
