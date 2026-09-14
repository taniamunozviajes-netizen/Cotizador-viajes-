/**
 * Hojas inferiores con detents (móvil y tablet). PURO: el componente mide la
 * pantalla y le pasa alturas en px.
 *
 * Mismo criterio que los separadores de escritorio: el gesto decide hacia dónde va
 * (proyección de momentum), se suelta en un detent y fuera de los límites resiste.
 */

import { rubberband } from "./layout";

export type Detent = "closed" | "peek" | "half" | "full";

/** Clase de dispositivo por ancho de viewport. */
export type DeviceClass = "mobile" | "tablet" | "desktop";

export function deviceClass(viewportWidth: number): DeviceClass {
  if (viewportWidth < 768) return "mobile";
  if (viewportWidth < 1100) return "tablet";
  return "desktop";
}

/** Altura visible de cada detent (px) para un alto de viewport. */
export function detentHeights(viewportHeight: number): Record<Detent, number> {
  return {
    closed: 0,
    peek: 72,
    half: Math.round(viewportHeight * 0.5),
    full: Math.round(viewportHeight - 56),
  };
}

/**
 * Detent al que cae la hoja al soltarla.
 * @param height   altura visible al soltar (px)
 * @param velocity px/s, positivo = hacia arriba (la hoja crece)
 * @param allowed  detents habilitados en esta hoja, en orden de altura
 */
export function snapSheet(
  height: number,
  velocity: number,
  viewportHeight: number,
  allowed: Detent[] = ["closed", "half", "full"],
): Detent {
  const heights = detentHeights(viewportHeight);
  const decel = 0.99;
  const projected = height + ((velocity / 1000) * decel) / (1 - decel);
  let best = allowed[0];
  let bestDist = Infinity;
  for (const d of allowed) {
    const dist = Math.abs(heights[d] - projected);
    if (dist < bestDist) {
      best = d;
      bestDist = dist;
    }
  }
  return best;
}

/** Altura mientras se arrastra: sigue al dedo y resiste por encima del detent mayor. */
export function dragHeight(raw: number, viewportHeight: number, allowed: Detent[] = ["closed", "half", "full"]): number {
  const heights = detentHeights(viewportHeight);
  const max = Math.max(...allowed.map((d) => heights[d]));
  const min = Math.min(...allowed.map((d) => heights[d]));
  return Math.round(rubberband(raw, min, max));
}
