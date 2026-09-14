"use client";

/**
 * Fantasma de "Agregar": un chip con el precio sale del botón que se tocó y cae sobre
 * el total de la cotización. Conecta causa y efecto entre dos zonas lejanas.
 *
 * El origen se captura en `pointerdown` (fase de captura) de cualquier elemento con
 * `data-fly`, porque cuando el ítem llega al estado el botón puede haber cambiado.
 */

import { EASE_OUT, flyKeyframes, spring } from "./motion";

let origin: { rect: DOMRect; label: string; at: number } | null = null;

/** Registra el listener global (una vez). Devuelve la función para quitarlo. */
export function installFlyOrigin(): () => void {
  const onDown = (e: PointerEvent) => {
    const el = (e.target as Element | null)?.closest?.("[data-fly]");
    if (!el) return;
    origin = { rect: el.getBoundingClientRect(), label: el.getAttribute("data-fly") || "", at: Date.now() };
  };
  document.addEventListener("pointerdown", onDown, true);
  return () => document.removeEventListener("pointerdown", onDown, true);
}

/** Lanza el fantasma hacia el primer destino visible. No hace nada si no hay origen reciente. */
export function flyToQuote(): void {
  const o = origin;
  origin = null;
  if (!o || Date.now() - o.at > 3000) return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const target = ["[data-fly-target]", ".ws-quote .qb-total-amount", ".ws-quote-rail .ws-rail-total", ".ws-quote"]
    .map((s) => document.querySelector(s))
    .find((el): el is Element => Boolean(el && (el as HTMLElement).offsetParent !== null));
  if (!target) return;

  const ghost = document.createElement("div");
  ghost.className = "fly-ghost";
  ghost.textContent = o.label || "+";
  document.body.appendChild(ghost);
  const gw = ghost.offsetWidth;
  const gh = ghost.offsetHeight;
  const from = { left: o.rect.left + o.rect.width / 2 - gw / 2, top: o.rect.top + o.rect.height / 2 - gh / 2, width: gw, height: gh };
  ghost.style.left = `${from.left}px`;
  ghost.style.top = `${from.top}px`;
  const to = target.getBoundingClientRect();
  const anim = ghost.animate(flyKeyframes(from, { left: to.left, top: to.top, width: to.width, height: to.height }), {
    duration: spring.fly.visualDuration * 1000 + 120,
    easing: `cubic-bezier(${EASE_OUT.join(",")})`,
    fill: "forwards",
  });
  anim.onfinish = () => {
    ghost.remove();
    target.classList.remove("is-landed");
    // reflow para reiniciar la animación de llegada
    void (target as HTMLElement).offsetWidth;
    target.classList.add("is-landed");
  };
}
