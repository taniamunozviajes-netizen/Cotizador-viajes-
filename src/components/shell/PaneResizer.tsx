"use client";

import { useRef } from "react";
import { motion, type MotionValue } from "motion/react";
import { dragBounds, rubberband, type Pane } from "@/lib/ui/layout";

interface Props {
  pane: Pane;
  /** Ancho actual de la columna (px), punto de partida del arrastre. */
  width: number;
  /** Posición horizontal del separador dentro de `.ws-body` (px; sigue al resorte). */
  left: MotionValue<number> | number;
  tight: boolean;
  /** Ancho en vivo mientras se arrastra (null al soltar). */
  onDrag: (width: number | null) => void;
  /** Soltó: el reducer hace snap al estado más cercano con la velocidad del gesto. */
  onRelease: (width: number, velocity: number) => void;
  /** Doble clic: vuelve al preset. */
  onReset: () => void;
}

/**
 * Separador arrastrable entre el workspace y un lateral. El panel sigue al puntero
 * (con resistencia elástica fuera de sus límites) y al soltar cae en el estado
 * discreto hacia donde iba el gesto: nunca queda un ancho arbitrario.
 */
export default function PaneResizer({ pane, width, left, tight, onDrag, onRelease, onReset }: Props) {
  const drag = useRef<{ x0: number; w0: number; samples: { t: number; w: number }[] } | null>(null);
  const { min, max } = dragBounds(pane, tight);
  // El copiloto crece hacia la derecha; la cotización, hacia la izquierda.
  const sign = pane === "copilot" ? 1 : -1;

  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const raw = d.w0 + sign * (e.clientX - d.x0);
    const w = Math.round(rubberband(raw, min, max));
    const t = performance.now();
    d.samples = [...d.samples.filter((s) => t - s.t < 100), { t, w: raw }];
    onDrag(w);
  }

  function end(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const raw = d.w0 + sign * (e.clientX - d.x0);
    const first = d.samples[0];
    const last = d.samples[d.samples.length - 1];
    const dt = first && last ? (last.t - first.t) / 1000 : 0;
    const velocity = dt > 0.01 ? (last.w - first.w) / dt : 0;
    onDrag(null);
    onRelease(Math.max(0, raw), velocity);
  }

  return (
    <motion.div
      className="ws-resizer"
      data-pane={pane}
      role="separator"
      aria-orientation="vertical"
      aria-label={pane === "copilot" ? "Ancho del copiloto" : "Ancho de la cotización"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={-1}
      title="Arrastrá para cambiar el ancho · doble clic vuelve al preset"
      style={{ left }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x0: e.clientX, w0: width, samples: [{ t: performance.now(), w: width }] };
        onDrag(width);
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onReset}
    />
  );
}
