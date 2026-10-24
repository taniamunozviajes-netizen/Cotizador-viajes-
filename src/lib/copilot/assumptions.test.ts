import { describe, expect, it } from "vitest";
import { assumptionDraft, assumptionDrafts, assumptionField, briefField, inferBriefField } from "./assumptions";

describe("campo de un supuesto", () => {
  it("normaliza los nombres de otras partes del pedido", () => {
    expect(briefField("dateWindow")).toBe("dates");
    expect(briefField("passengers")).toBe("pax");
    expect(briefField("route")).toBe("route");
    expect(briefField("cualquiera")).toBeUndefined();
  });

  it("deduce el chip solo si el texto habla de uno", () => {
    expect(inferBriefField("Origen Córdoba Argentina (COR)")).toBe("route");
    expect(inferBriefField("Destino Madrid (MAD)")).toBe("route");
    expect(inferBriefField("1 adulto, clase económica")).toBe("pax");
    expect(inferBriefField("Solo ida")).toBe("nights");
    expect(inferBriefField("Salida desde el 01/11")).toBe("dates");
    expect(inferBriefField("Noviembre 2026, estadía de 1 semana (7 noches)")).toBeUndefined();
    expect(inferBriefField("Clase económica")).toBeUndefined();
    // "mayores" no es el mes de mayo.
    expect(inferBriefField("Dos mayores de 65")).toBeUndefined();
  });

  it("el campo explícito gana sobre el texto", () => {
    expect(assumptionField({ field: "dateWindow", text: "Noviembre, 1 semana" })).toBe("dates");
  });

  it("acepta texto suelto u objeto, y descarta lo vacío", () => {
    expect(assumptionDraft("1 adulto")).toEqual({ field: "pax", text: "1 adulto" });
    expect(assumptionDraft({ field: "nights", text: "7 noches" })).toEqual({ field: "nights", text: "7 noches" });
    expect(assumptionDraft({ text: "Clase económica" })).toEqual({ text: "Clase económica" });
    expect(assumptionDrafts(["", 3, null, "Destino Madrid"])).toEqual([{ field: "route", text: "Destino Madrid" }]);
  });
});
