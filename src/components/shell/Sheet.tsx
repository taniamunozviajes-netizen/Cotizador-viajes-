"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, useSpring } from "motion/react";
import { detentHeights, dragHeight, snapSheet, type Detent } from "@/lib/ui/sheet";
import { fade, spring } from "@/lib/ui/motion";

interface Props {
  label: string;
  detent: Detent;
  onDetent: (d: Detent) => void;
  allowed?: Detent[];
  /** Encabezado fijo de la hoja (se arrastra desde acá). */
  header?: ReactNode;
  children: ReactNode;
}

function useViewportHeight(): number {
  const [h, setH] = useState(800);
  useEffect(() => {
    const read = () => setH(window.innerHeight);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return h;
}

/**
 * Hoja inferior con detents (cerrada / media / completa). Se arrastra desde el
 * encabezado: sigue al dedo, resiste por encima del máximo y al soltar cae en el
 * detent hacia donde iba el gesto, con la velocidad heredada por el resorte.
 * Sólida con velo detrás (es una superficie de trabajo, no un adorno).
 */
export default function Sheet({ label, detent, onDetent, allowed = ["closed", "half", "full"], header, children }: Props) {
  const vh = useViewportHeight();
  const reduce = useReducedMotion();
  const heights = detentHeights(vh);
  const height = useSpring(heights[detent], { bounce: spring.sheet.bounce, visualDuration: spring.sheet.visualDuration });
  const drag = useRef<{ y0: number; h0: number; samples: { t: number; h: number }[] } | null>(null);

  useEffect(() => {
    if (drag.current) return;
    if (reduce) height.jump(heights[detent]);
    else height.set(heights[detent]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detent, vh, reduce]);

  function down(e: React.PointerEvent) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const h0 = height.get();
    drag.current = { y0: e.clientY, h0, samples: [{ t: performance.now(), h: h0 }] };
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const raw = d.h0 + (d.y0 - e.clientY);
    const t = performance.now();
    d.samples = [...d.samples.filter((s) => t - s.t < 100), { t, h: raw }];
    height.jump(dragHeight(raw, vh, allowed));
  }
  function up(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const raw = d.h0 + (d.y0 - e.clientY);
    const first = d.samples[0];
    const last = d.samples[d.samples.length - 1];
    const dt = (last.t - first.t) / 1000;
    const velocity = dt > 0.01 ? (last.h - first.h) / dt : 0;
    // Un toque sin arrastre alterna media ↔ completa.
    const moved = Math.abs(raw - d.h0) > 6;
    const next = moved ? snapSheet(raw, velocity, vh, allowed) : detent === "full" ? "half" : "full";
    if (next === detent) height.set(heights[next]);
    onDetent(next);
  }

  const open = detent !== "closed";
  return (
    <>
      {/* El panel nunca se desmonta (su altura la lleva el resorte); el velo sí, y
          hasta ahora se cortaba en un frame mientras la hoja seguía bajando. */}
      <AnimatePresence>
        {open && (
          <motion.div
            className="sheet-scrim"
            data-detent={detent}
            onClick={() => onDetent("closed")}
            aria-hidden="true"
            exit={{ opacity: 0 }}
            transition={fade.out}
          />
        )}
      </AnimatePresence>
      <motion.section
        className="sheet"
        role="dialog"
        aria-modal={detent === "full" || undefined}
        aria-label={label}
        aria-hidden={!open || undefined}
        data-detent={detent}
        style={{ height }}
      >
        <div className="sheet-head" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <span className="sheet-grabber" aria-hidden="true" />
          {header}
        </div>
        <div className="sheet-body">{children}</div>
      </motion.section>
    </>
  );
}
