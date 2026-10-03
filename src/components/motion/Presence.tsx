"use client";

import { AnimatePresence } from "motion/react";

/**
 * Salida animada para lo que hoy entra con `@keyframes` y se va en un frame.
 *
 * El proyecto tiene ocho superficies —diálogos, velos, popovers, el date picker,
 * la barra móvil— que emergen con `pop` y al cerrarse desaparecen de golpe, porque
 * el padre las monta con `{open && ...}` y React desmonta sin esperar a nadie.
 *
 * Este wrapper NO agrega ningún nodo al DOM: sólo retiene al hijo mientras corre su
 * salida. Eso importa acá porque los velos son `position: fixed` y varios flotantes
 * dependen de su posición en el árbol; un `div` intermedio sería una fuente silenciosa
 * de bugs de layout. El hijo se marca con `data-exiting` durante la salida y el CSS
 * decide cómo se va — mismo lugar donde ya vive la entrada.
 *
 * La salida es más corta que la entrada (110ms vs 160ms): al abrir uno mira, al
 * cerrar ya decidió. Ese criterio ya estaba en los tokens (`fade.out`); esto lo aplica.
 *
 * Con "reducir movimiento" el CSS global ya recorta toda duración a 1ms
 * (workspace.css), así que la salida se vuelve instantánea sin lógica extra.
 */

type Props = {
  /** Si el contenido debe estar presente. */
  open: boolean;
  children: React.ReactNode;
};

export default function Presence({ open, children }: Props) {
  return <AnimatePresence>{open ? children : null}</AnimatePresence>;
}
