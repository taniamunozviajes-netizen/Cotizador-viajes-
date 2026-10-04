/**
 * Registro de pedidos que el sistema NO pudo servir.
 *
 * Nace de un problema concreto: el plan condiciona construir multi-city nativo
 * (F9) a "que se registren pedidos reales". Pero no había con qué registrarlos,
 * así que el criterio era inverificable — no se puede afirmar "no hubo demanda"
 * cuando nunca hubo forma de medirla. Un pedido que el sistema no sabe servir se
 * degradaba en silencio y nadie se enteraba.
 *
 * Mismo patrón append-only que `priceHistory` (JSONL en `.metrics/`), por la
 * misma razón: es best-effort. Que falle el disco nunca puede tumbar una
 * cotización — el vendedor está atendiendo a alguien.
 *
 * Lo que se guarda es deliberadamente ACOTADO: la forma del pedido y la ruta,
 * no el texto libre del brief. Alcanza para contar demanda y no arrastra datos
 * del cliente a un archivo de métricas.
 */

import fs from "node:fs";
import path from "node:path";
import { dataPath } from "@/lib/dataDir";

/** Qué capacidad faltó. Hoy una sola; el tipo deja lugar sin rediseñar. */
export type UnservedKind = "multi-city";

export interface UnservedRequest {
  kind: UnservedKind;
  /** Ciudades en orden (IATA). La ruta pedida, sin el texto del brief. */
  stops: string[];
  /** Qué frase disparó la detección. Sirve para auditar falsos positivos. */
  matchedPhrase: string | null;
  at: string;
}

const DEFAULT_FILE = dataPath(".metrics", "unserved.jsonl");

export function createUnservedStore(file: string = DEFAULT_FILE) {
  return {
    record(req: Omit<UnservedRequest, "at">, now: () => string = () => new Date().toISOString()): void {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ ...req, at: now() }) + "\n", "utf8");
      } catch {
        /* best-effort: nunca romper una cotización por una métrica */
      }
    },

    read(kind?: UnservedKind): UnservedRequest[] {
      try {
        if (!fs.existsSync(file)) return [];
        return fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => {
            try {
              return JSON.parse(l) as UnservedRequest;
            } catch {
              return null;
            }
          })
          .filter((r): r is UnservedRequest => Boolean(r) && (!kind || r!.kind === kind));
      } catch {
        return [];
      }
    },

    /**
     * Cuántos pedidos de cada tipo. Es el número que decide si vale la pena
     * construir la capacidad: con dos pedidos en tres meses, no; con veinte, sí.
     */
    countByKind(): Record<string, number> {
      const out: Record<string, number> = {};
      for (const r of this.read()) out[r.kind] = (out[r.kind] ?? 0) + 1;
      return out;
    },

    /** Las rutas más pedidas de un tipo, para saber QUÉ construir primero. */
    topRoutes(kind: UnservedKind, limit = 5): Array<{ route: string; count: number }> {
      const counts = new Map<string, number>();
      for (const r of this.read(kind)) {
        const key = r.stops.join("→");
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return [...counts.entries()]
        .map(([route, count]) => ({ route, count }))
        .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route))
        .slice(0, limit);
    },
  };
}

export const unservedStore = createUnservedStore();
