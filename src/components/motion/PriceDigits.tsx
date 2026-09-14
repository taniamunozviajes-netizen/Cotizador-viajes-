"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { fade } from "@/lib/ui/motion";

interface Props {
  value: number;
  format: (n: number) => string;
  className?: string;
}

/**
 * Un monto que cambia con un fundido corto de su texto (sin contar números: un
 * count-up hace leer valores intermedios que no existen). Sube si el monto aumentó,
 * baja si bajó: la dirección dice algo. Con "reducir movimiento", solo fundido.
 */
export default function PriceDigits({ value, format, className }: Props) {
  const reduce = useReducedMotion();
  const text = format(value);
  return (
    <span className={`price-digits ${className ?? ""}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className="price-digits-v"
          initial={{ opacity: 0, y: reduce ? 0 : 6 }}
          animate={{ opacity: 1, y: 0, transition: { duration: 0.18, ease: fade.in.ease } }}
          exit={{ opacity: 0, y: reduce ? 0 : -6, transition: { duration: fade.out.duration, ease: fade.out.ease } }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
