import { describe, expect, it } from "vitest";
import { classifyMagnitude } from "./types";

describe("classifyMagnitude", () => {
  it("devuelve 'none' si falta algún precio, si el previo no es positivo o si no hubo mejora", () => {
    // Si falta alguno de los valores, no hay cómo comparar
    expect(classifyMagnitude(null, 1000)).toBe("none");
    expect(classifyMagnitude(1000, null)).toBe("none");
    expect(classifyMagnitude(null, null)).toBe("none");

    // Si el precio base es cero o negativo, no se puede calcular porcentaje
    expect(classifyMagnitude(0, 1000)).toBe("none");
    expect(classifyMagnitude(-100, 1000)).toBe("none");

    // Si el precio actual es igual o peor, no movió la aguja para bien
    expect(classifyMagnitude(1000, 1000)).toBe("none");
    expect(classifyMagnitude(1000, 1050)).toBe("none");
  });

  it("devuelve 'slight' para mejoras menores al 3%", () => {
    // 1000 -> 980 representa un 2% de mejora
    expect(classifyMagnitude(1000, 980)).toBe("slight");
  });

  it("devuelve 'notable' para mejoras entre 3% y menos del 10%", () => {
    // 1000 -> 950 representa un 5% de mejora
    expect(classifyMagnitude(1000, 950)).toBe("notable");
  });

  it("devuelve 'large' para mejoras a partir del 10%", () => {
    // 1000 -> 800 representa un 20% de mejora
    expect(classifyMagnitude(1000, 800)).toBe("large");
  });

  it("respeta los bordes exactos del 3% y 10%", () => {
    // 1000 -> 970 es 3% exacto: no es menor a 3%, entra en 'notable'
    expect(classifyMagnitude(1000, 970)).toBe("notable");

    // 1000 -> 900 es 10% exacto: no es menor a 10%, entra en 'large'
    expect(classifyMagnitude(1000, 900)).toBe("large");
  });
});
