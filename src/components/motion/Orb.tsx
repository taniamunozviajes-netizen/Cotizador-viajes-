"use client";

import { ThinkingOrb, type OrbSize, type OrbState } from "thinking-orbs";

/**
 * El orbe dice EN QUÉ ANDA la IA, no que "algo está cargando" — para eso están
 * los esqueletos, que conservan la forma real de lo que va a llegar. Los dos
 * conviven: el esqueleto ubica el precio antes de que exista, el orbe explica
 * por qué todavía no existe.
 *
 * El tema se resuelve solo: la librería observa el `data-theme` del documento,
 * que es justo la convención que usa globals.css. Y si el sistema pide menos
 * movimiento, la librería pinta un cuadro fijo — no hace falta apagarla a mano.
 */

/** Las fases reales del cotizador, en el orden en que ocurren. */
export type OrbPhase =
  | "interpretando" // leer el pedido del vendedor → QuoteIntent
  | "planeando" // armar el plan de búsqueda
  | "buscando" // descubrimiento mes × noches, tarifas
  | "puntuando" // motor de scoring sobre el pool
  | "componiendo" // redactar propuesta / explicación
  | "escuchando" // esperando al humano
  | "esperando"; // latido neutro, sin fase conocida

/**
 * Cada fase toma el estado cuyo movimiento la cuenta:
 * interpretar es desenredar (`solving`), planear es tender cables entre
 * destinos (`connecting`), buscar es barrer el globo (`searching`),
 * puntuar es trenzar señales en un número (`weaving`).
 */
const PHASE_STATE: Record<OrbPhase, OrbState> = {
  interpretando: "solving",
  planeando: "connecting",
  buscando: "searching",
  puntuando: "weaving",
  componiendo: "composing",
  escuchando: "listening",
  esperando: "breathing",
};

/** Lo que lee un lector de pantalla — el canvas no dice nada por sí solo. */
const PHASE_LABEL: Record<OrbPhase, string> = {
  interpretando: "Interpretando el pedido",
  planeando: "Planeando la búsqueda",
  buscando: "Buscando tarifas",
  puntuando: "Puntuando opciones",
  componiendo: "Componiendo la propuesta",
  escuchando: "Esperando tu respuesta",
  esperando: "Trabajando",
};

type Props = {
  phase: OrbPhase;
  /**
   * 64 y 20 son dos diseños distintos (cada uno con su cantidad de puntos y su
   * velocidad), no un factor de escala: 64 para el copiloto, 20 en línea.
   */
  size?: OrbSize;
  /** Texto alternativo si la fase no alcanza para explicar el contexto. */
  label?: string;
  /**
   * El orbe va dentro de algo que YA se anuncia (un esqueleto con `role="status"`):
   * se calla para no leer dos veces lo mismo.
   */
  decorative?: boolean;
  paused?: boolean;
  className?: string;
};

export default function Orb({ phase, size = 20, label, decorative, paused, className }: Props) {
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "status", "aria-label": label ?? PHASE_LABEL[phase] } as const);
  return (
    <ThinkingOrb
      state={PHASE_STATE[phase]}
      size={size}
      theme="auto"
      paused={paused}
      className={className}
      {...a11y}
    />
  );
}
