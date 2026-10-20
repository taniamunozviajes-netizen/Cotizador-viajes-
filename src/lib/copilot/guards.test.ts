import { describe, expect, it } from "vitest";
import { MAX_DAYS_AHEAD, checkDates, checkIata, checkPax, emptyGuard } from "./guards";

const TODAY = "2026-10-20";

describe("guardas de argumentos", () => {
  it("IATA: formato inválido es error; desconocido bien formado, solo aviso", () => {
    const g = emptyGuard();
    checkIata(["EZE", "BUE", "TUC", "XQZ", "MADRID"], "Destino", g);
    expect(g.errors).toEqual(['Destino: "MADRID" no es un código IATA (3 letras).']);
    // TUC no está en el padrón local y es una ruta legítima: avisa, no bloquea.
    expect(g.warnings.join(" ")).toContain("XQZ");
    expect(g.warnings.join(" ")).not.toContain("EZE");
    expect(g.warnings.join(" ")).not.toContain("BUE");
  });

  it("fechas: pasada, vuelta antes de la ida, fuera del horizonte de venta", () => {
    const past = emptyGuard();
    checkDates({ departureDate: "2026-10-01" }, TODAY, past);
    expect(past.errors[0]).toContain("ya pasó");

    const inverted = emptyGuard();
    checkDates({ departureDate: "2027-03-12", returnDate: "2027-03-01" }, TODAY, inverted);
    expect(inverted.errors[0]).toContain("no puede ser anterior");

    const far = emptyGuard();
    checkDates({ departureDate: "2027-12-01" }, TODAY, far);
    expect(far.errors[0]).toContain(`${MAX_DAYS_AHEAD} días`);

    const ok = emptyGuard();
    checkDates({ departureDate: "2027-03-12", returnDate: "2027-03-26" }, TODAY, ok);
    expect(ok).toEqual({ errors: [], warnings: [] });
  });

  it("una ventana que empezó ayer pero llega a hoy es válida; las fechas pasadas se avisan", () => {
    const win = emptyGuard();
    checkDates({ departureDate: "2026-10-15", windowDays: 30 }, TODAY, win);
    expect(win.errors).toEqual([]);

    const days = emptyGuard();
    checkDates({ departureDate: "2026-10-18", departureDates: ["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"] }, TODAY, days);
    expect(days.errors).toEqual([]);
    expect(days.warnings[0]).toContain("2 fecha(s)");
  });

  it("ventana máxima de 60 días", () => {
    const g = emptyGuard();
    checkDates({ departureDate: "2026-11-01", windowDays: 61 }, TODAY, g);
    expect(g.errors.some((e) => e.includes("60"))).toBe(true);
  });

  it("pasajeros: 1 a 9, al menos un adulto, un bebé en brazos por adulto", () => {
    const many = emptyGuard();
    checkPax({ adults: 6, children: 4 }, many);
    expect(many.errors[0]).toContain("9");
    const lap = emptyGuard();
    checkPax({ adults: 1, infantsOnLap: 2 }, lap);
    expect(lap.errors[0]).toContain("bebé");
    const ok = emptyGuard();
    checkPax({ adults: 2, children: 1 }, ok);
    expect(ok.errors).toEqual([]);
  });
});
