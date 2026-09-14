import { describe, expect, it } from "vitest";
import { detentHeights, deviceClass, dragHeight, snapSheet } from "./sheet";

const VH = 812;

describe("deviceClass", () => {
  it("cortes 768 y 1100", () => {
    expect(deviceClass(375)).toBe("mobile");
    expect(deviceClass(767)).toBe("mobile");
    expect(deviceClass(768)).toBe("tablet");
    expect(deviceClass(1099)).toBe("tablet");
    expect(deviceClass(1100)).toBe("desktop");
  });
});

describe("snapSheet", () => {
  it("sin velocidad cae en el detent más cercano", () => {
    expect(snapSheet(380, 0, VH)).toBe("half");
    expect(snapSheet(700, 0, VH)).toBe("full");
    expect(snapSheet(90, 0, VH)).toBe("closed");
  });

  it("un tirón hacia abajo cierra aunque se suelte cerca de la mitad", () => {
    expect(snapSheet(400, -2500, VH)).toBe("closed");
  });

  it("un tirón hacia arriba abre completo", () => {
    expect(snapSheet(420, 3000, VH)).toBe("full");
  });

  it("respeta los detents habilitados", () => {
    expect(snapSheet(60, 0, VH, ["peek", "full"])).toBe("peek");
  });
});

describe("dragHeight", () => {
  it("sigue al dedo adentro y resiste por encima del detent mayor", () => {
    const { full } = detentHeights(VH);
    expect(dragHeight(300, VH)).toBe(300);
    expect(dragHeight(full + 200, VH)).toBeLessThan(full + 120);
    expect(dragHeight(full + 200, VH)).toBeGreaterThan(full);
  });
});
