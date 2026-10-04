/**
 * researchMetrics — registro persistente de la métrica de valor del research (Fase 3).
 *
 * Cada research anota una línea JSON en `.metrics/research.jsonl` (gitignoreado) con
 * su `DirectorMetric` + timestamp. Así, a lo largo del tiempo, se puede comparar la
 * ruta DIRIGIDA por IA contra la escalera DETERMINISTA (¿tarifa igual/mejor con
 * igual/menos gasto y en menos movidas?). Sin esta medición, la orquestación IA NO
 * se promueve a default.
 *
 * SOLO server (fs). Best-effort: si el disco falla, no rompe el research.
 */

import fs from "node:fs";
import path from "node:path";
import type { DirectorMetric } from "./researchDirector";
import { dataPath } from "@/lib/dataDir";

export interface MetricRecord extends DirectorMetric {
  /** ISO del momento del research. */
  at: string;
}

/** Resumen agregado directed vs. determinista (para mostrar si la IA aporta). */
export interface MetricsSummary {
  total: number;
  directed: { runs: number; avgMovesToBest: number | null; avgCalls: number | null };
  deterministic: { runs: number; avgMovesToBest: number | null; avgCalls: number | null };
}

const DEFAULT_FILE = dataPath(".metrics", "research.jsonl");

/** Fábrica sobre un archivo (para testear en temp). */
export function createMetricsStore(file: string = DEFAULT_FILE) {
  return {
    /** Anota una línea con la métrica (best-effort). */
    record(metric: DirectorMetric): void {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const rec: MetricRecord = { ...metric, at: new Date().toISOString() };
        fs.appendFileSync(file, JSON.stringify(rec) + "\n", "utf8");
      } catch {
        /* disco lleno / permisos: la métrica es best-effort */
      }
    },

    /** Lee todas las líneas (tolerante a líneas rotas). */
    read(): MetricRecord[] {
      try {
        return fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => {
            try {
              return JSON.parse(l) as MetricRecord;
            } catch {
              return null;
            }
          })
          .filter((r): r is MetricRecord => r !== null);
      } catch {
        return [];
      }
    },

    /** Resumen agregado directed vs. determinista. */
    summary(): MetricsSummary {
      const rows = this.read();
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
      const d = rows.filter((r) => r.directed);
      const nd = rows.filter((r) => !r.directed);
      return {
        total: rows.length,
        directed: {
          runs: d.length,
          avgMovesToBest: avg(d.map((r) => r.directedMovesToBest)),
          avgCalls: avg(d.map((r) => r.callsSpent)),
        },
        deterministic: {
          runs: nd.length,
          avgMovesToBest: avg(nd.map((r) => r.deterministicMovesToBest)),
          avgCalls: avg(nd.map((r) => r.callsSpent)),
        },
      };
    },
  };
}

/** Instancia por defecto (`.metrics/research.jsonl`). */
export const researchMetricsStore = createMetricsStore();
