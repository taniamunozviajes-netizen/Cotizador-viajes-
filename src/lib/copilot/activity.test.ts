import { describe, expect, it } from "vitest";
import { paramsLines, sourceLabel } from "./activity";

describe("activity: parámetros en palabras", () => {
  it("ruta, fechas, noches, pasajeros y fuentes", () => {
    expect(paramsLines({ origins: ["TUC"], destinations: ["AEP", "EZE"], departureDates: ["2027-01-01", "2027-01-02", "2027-01-30"], adults: 1, providers: ["itamx", "gflights"] })).toEqual([
      "TUC → AEP/EZE",
      "3 fechas: 01/01–30/01",
      "1 adulto",
      "fuentes: ITA Matrix, Google Flights",
    ]);
    expect(paramsLines({ origin: "EZE", destination: "MAD", startDate: "2027-03-01", windowDays: 20, nightsMin: 7, nightsMax: 10, adults: 2, children: 1 })).toEqual([
      "EZE → MAD",
      "salidas 01/03 + 20 días",
      "7–10 noches",
      "2 adultos + 1 menor",
    ]);
    expect(sourceLabel("searchapi")).toMatch(/pago/);
  });
});
