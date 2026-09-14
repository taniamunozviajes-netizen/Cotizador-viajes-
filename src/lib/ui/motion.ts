/**
 * Tokens de movimiento del workspace (F7). Un solo lugar para los resortes: la UI no
 * inventa duraciones sueltas.
 *
 * Criterios (skill apple-design):
 *  - Resortes sin rebote para lo estructural (paneles, pestañas): el layout no "salta".
 *  - Un poco de rebote solo en lo que se lanza con la mano (hojas, el fantasma de agregar).
 *  - Salidas más cortas que entradas.
 *  - Todo interrumpible: un resorte retoma desde donde está, nunca desde el principio.
 *  - Con "reducir movimiento" solo quedan fundidos cortos.
 */

export interface SpringToken {
  type: "spring";
  bounce: number;
  /** Duración percibida en segundos (motion `visualDuration`). */
  visualDuration: number;
}

export interface TweenToken {
  type: "tween";
  duration: number;
  ease: [number, number, number, number];
}

export const spring = {
  /** Pestañas, indicadores, estados de botón. */
  snappy: { type: "spring", bounce: 0, visualDuration: 0.25 },
  /** Lo común: listas que entran, cambios de contenido. */
  default: { type: "spring", bounce: 0, visualDuration: 0.35 },
  /** Columnas y laterales: grande y sin rebote. */
  panel: { type: "spring", bounce: 0, visualDuration: 0.42 },
  /** Hojas arrastrables (móvil). */
  sheet: { type: "spring", bounce: 0.15, visualDuration: 0.32 },
  /** El fantasma de "Agregar" viajando a la cotización. */
  fly: { type: "spring", bounce: 0.1, visualDuration: 0.45 },
} as const satisfies Record<string, SpringToken>;

/** Curva "ease-out expo" de la app, para CSS y WAAPI. */
export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const fade = {
  in: { type: "tween", duration: 0.16, ease: EASE_OUT },
  out: { type: "tween", duration: 0.11, ease: [0.4, 0, 1, 1] },
} as const satisfies Record<string, TweenToken>;

/** Con "reducir movimiento", cualquier transición se vuelve un fundido corto. */
export function reduced<T extends SpringToken | TweenToken>(token: T, reduce: boolean): T | TweenToken {
  return reduce ? { type: "tween", duration: 0.12, ease: EASE_OUT } : token;
}

/** Bezier CSS equivalente a un token (para transiciones CSS, p. ej. grid-template-columns). */
export function cssTransition(token: SpringToken | TweenToken): string {
  if (token.type === "tween") return `${Math.round(token.duration * 1000)}ms cubic-bezier(${token.ease.join(", ")})`;
  // Sin rebote, un resorte crítico se parece a una ease-out larga.
  const ms = Math.round(token.visualDuration * 1000 * (token.bounce > 0 ? 1.2 : 1));
  return `${ms}ms cubic-bezier(0.32, 0.72, 0, 1)`;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Keyframes del fantasma de "Agregar": sale del centro del botón y cae sobre el total
 * de la cotización, achicándose. Arco suave: sube un poco antes de bajar (se lee como
 * un objeto lanzado, no como un teletransporte).
 */
export function flyKeyframes(from: Rect, to: Rect): { transform: string; opacity: number }[] {
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  const tx = to.left + to.width / 2;
  const ty = to.top + to.height / 2;
  const dx = tx - fx;
  const dy = ty - fy;
  const lift = Math.min(80, Math.abs(dx) * 0.12 + 24);
  return [
    { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
    { transform: `translate(${Math.round(dx * 0.5)}px, ${Math.round(dy * 0.5 - lift)}px) scale(0.9)`, opacity: 1 },
    { transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px) scale(0.6)`, opacity: 0 },
  ];
}
