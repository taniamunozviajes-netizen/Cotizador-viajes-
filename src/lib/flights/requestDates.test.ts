import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  dateIssueMessage,
  dateRangeIssues,
  flightSearchSchema,
  multiFlightSearchSchema,
  withDateChecks,
} from "./request";

const TODAY = "2026-10-04";
const base = { origin: "EZE", destination: "MIA" };

describe("dateRangeIssues", () => {
  it("acepta ida hoy o futura", () => {
    expect(dateRangeIssues({ departureDate: TODAY }, TODAY)).toEqual([]);
    expect(dateRangeIssues({ departureDate: "2026-12-10", returnDate: "2026-12-20" }, TODAY)).toEqual([]);
  });

  it("rechaza ida pasada, con las dos fechas en el mensaje", () => {
    const issues = dateRangeIssues({ departureDate: "2026-10-03" }, TODAY);
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toBe("departureDate");
    expect(issues[0].message).toContain("03/10/2026");
    expect(issues[0].message).toContain("04/10/2026");
  });

  it("rechaza vuelta anterior a la ida; acepta vuelta el mismo día", () => {
    const bad = dateRangeIssues({ departureDate: "2026-12-10", returnDate: "2026-12-09" }, TODAY);
    expect(bad.map((i) => i.path)).toEqual(["returnDate"]);
    expect(dateRangeIssues({ departureDate: "2026-12-10", returnDate: "2026-12-10" }, TODAY)).toEqual([]);
  });

  it("con ventana, el inicio puede haber pasado si la ventana llega a hoy", () => {
    // "Octubre" pedido el 4: arranca el 1, 31 días → válido.
    expect(dateRangeIssues({ departureDate: "2026-10-01" }, TODAY, 31)).toEqual([]);
    // Ventana que termina justo hoy → válida; la que termina ayer → no.
    expect(dateRangeIssues({ departureDate: "2026-10-01" }, TODAY, 4)).toEqual([]);
    expect(dateRangeIssues({ departureDate: "2026-10-01" }, TODAY, 3)).toHaveLength(1);
  });

  it("usa startDate como inicio de la ventana cuando viene", () => {
    const data = { departureDate: "2026-09-01", startDate: "2026-10-01" };
    expect(dateRangeIssues(data, TODAY, 31)).toEqual([]);
  });
});

describe("withDateChecks", () => {
  it("valida el schema base y deja pasar un pedido correcto", () => {
    const schema = withDateChecks(flightSearchSchema, { today: TODAY });
    const ok = schema.safeParse({ ...base, departureDate: "2026-12-10", returnDate: "2026-12-20" });
    expect(ok.success).toBe(true);
  });

  it("falla con mensaje legible en fecha pasada", () => {
    const schema = withDateChecks(flightSearchSchema, { today: TODAY });
    const r = schema.safeParse({ ...base, departureDate: "2026-01-10" });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(dateIssueMessage(r.error)).toContain("ya pasó");
      expect(r.error.flatten().fieldErrors.departureDate).toBeDefined();
    }
  });

  it("aplica sobre el schema combinado (multi-aeropuerto)", () => {
    const schema = withDateChecks(multiFlightSearchSchema, { today: TODAY });
    const r = schema.safeParse({
      origins: "EZE,AEP",
      destinations: "MIA",
      departureDate: "2026-12-10",
      returnDate: "2026-12-01",
    });
    expect(r.success).toBe(false);
    if (!r.success) expect(dateIssueMessage(r.error)).toContain("anterior a la ida");
  });

  it("toma la ventana del propio pedido", () => {
    const schema = withDateChecks(flightSearchSchema.extend({ days: z.number().default(30) }), {
      today: TODAY,
      windowDays: (d) => d.days as number,
    });
    expect(schema.safeParse({ ...base, departureDate: "2026-10-01" }).success).toBe(true);
    expect(schema.safeParse({ ...base, departureDate: "2026-08-01" }).success).toBe(false);
  });

  it("dateIssueMessage es null cuando el error no es de fechas", () => {
    const r = withDateChecks(flightSearchSchema, { today: TODAY }).safeParse({ origin: "X" });
    expect(r.success).toBe(false);
    if (!r.success) expect(dateIssueMessage(r.error)).toBeNull();
  });
});
