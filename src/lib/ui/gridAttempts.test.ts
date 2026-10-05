import { describe, expect, it } from "vitest";
import { attemptSummary } from "./gridAttempts";

describe("attemptSummary", () => {
  it("sin rastro no hay nada que mostrar", () => {
    expect(attemptSummary({})).toEqual({ lines: [], failedReferences: [], sidecarDown: false });
  });

  it("una referencia apagada se marca y pide prender el sidecar", () => {
    const s = attemptSummary({
      attempts: [
        { id: "itamx", status: "failed", code: "sidecar_unreachable", message: "x" },
        { id: "gflights", status: "failed", code: "blocked" },
        { id: "ignav-net", status: "ok", cells: 40 },
      ],
    });
    expect(s.lines.map((l) => `${l.name}: ${l.text}`)).toEqual([
      "ITA (consulta directa): apagado",
      "Google Flights: bloqueado",
      "Ignav (neto): 40 celdas",
    ]);
    expect(s.failedReferences.map((l) => l.id)).toEqual(["itamx", "gflights"]);
    expect(s.sidecarDown).toBe(true);
  });

  it("una referencia sin precios no es una falla", () => {
    const s = attemptSummary({
      attempts: [
        { id: "gflights", status: "empty" },
        { id: "itamx", status: "ok", cells: 1 },
      ],
    });
    expect(s.failedReferences).toEqual([]);
    expect(s.lines[1].text).toBe("1 celda");
  });
});
