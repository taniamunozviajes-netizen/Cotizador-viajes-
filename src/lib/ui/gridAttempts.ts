/**
 * Rastro de fuentes de la grilla, listo para mostrar: qué respondió cada una y si
 * alguna fuente de REFERENCIA quedó afuera. Puro, para que la regla que importa
 * —una referencia caída se avisa, no se reemplaza en silencio— tenga test.
 */

import type { DiscoveryGrid, GridSourceAttempt } from "@/lib/flights/discovery";

const NAMES: Record<string, string> = {
  itamx: "ITA (consulta directa)",
  gflights: "Google Flights",
  travelpayouts: "Travelpayouts",
  "ignav-net": "Ignav (neto)",
};

/** Respaldos pagos que pueden responder en lugar de la fuente directa. */
const VIA: Record<string, string> = { searchapi: "SearchApi" };

/** Fuentes que no son de referencia (el fan-out vendible). */
const NOT_REFERENCE = new Set(["ignav-net"]);

export interface AttemptLine {
  id: string;
  name: string;
  /** "54 celdas", "bloqueado", "apagado"… */
  text: string;
  /** Detalle para el `title`. */
  detail?: string;
  bad: boolean;
  /** Aportó precios a la grilla. */
  ok: boolean;
}

export interface AttemptSummary {
  lines: AttemptLine[];
  /** Referencias que NO aportaron por una falla (no por falta de precios). */
  failedReferences: AttemptLine[];
  /** true si alguna de esas fallas es un sidecar apagado. */
  sidecarDown: boolean;
}

function shortText(a: GridSourceAttempt): string {
  if (a.status === "ok") {
    const cells = `${a.cells ?? 0} celda${a.cells === 1 ? "" : "s"}`;
    return a.via ? `${cells} (por ${VIA[a.via] ?? a.via}, pago)` : cells;
  }
  if (a.status === "empty") return "sin precios";
  if (a.status === "skipped") return "en pausa";
  switch (a.code) {
    case "sidecar_unreachable":
      return "apagado";
    case "blocked":
      return "bloqueado";
    case "timeout":
      return "no respondió a tiempo";
    case "rate_limit":
      return "limitado";
    default:
      return "falló";
  }
}

export function attemptSummary(grid: Pick<DiscoveryGrid, "attempts">): AttemptSummary {
  const attempts = grid.attempts ?? [];
  const lines = attempts.map<AttemptLine>((a) => ({
    id: a.id,
    name: NAMES[a.id] ?? a.id,
    text: shortText(a),
    detail: a.message,
    bad: a.status === "failed" || a.status === "skipped",
    ok: a.status === "ok",
  }));
  const failedReferences = lines.filter((l) => l.bad && !NOT_REFERENCE.has(l.id));
  const sidecarDown = attempts.some(
    (a) => a.code === "sidecar_unreachable" && !NOT_REFERENCE.has(a.id),
  );
  return { lines, failedReferences, sidecarDown };
}
