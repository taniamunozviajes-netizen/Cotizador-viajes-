# AUDIT-B — Performance de animación, consistencia y accesibilidad (READ-ONLY)

Fecha: 2026-09-18 · Alcance: `src/app/globals.css` (1.611 líneas), `src/app/workspace.css` (3.083 líneas), 36 componentes TSX, `src/lib/ui/motion.ts`, `src/lib/ui/fly.ts`, `thinking-orbs@0.3.1`.
Método: censo exhaustivo por grep + lectura de contexto de cada declaración. No se editó ningún archivo del proyecto.

---

## 1. Censo de movimiento

### 1a. Totales

| Métrica | Valor |
|---|---|
| Declaraciones `transition:` activas | 24 (globals 13, workspace 11) |
| Declaraciones `animation:` activas | 25 (globals 7, workspace 18) |
| Declaraciones `animation: none` (resets) | 9 |
| **Total declaraciones animadas activas** | **49** |
| `@keyframes` definidos | 18 (globals 7: `rise`, `fade`, `pop`, `expand`, `cellIn`, `shimmer`, `dpIn`; workspace 11: `ws-pulse`, `ws-slide-in`, `ws-proposal-in`, `qb-spin`, `ws-panel-in-r`, `ws-panel-in-l`, `ws-land`, `qb-new`, `ws-cell-in`, `fade-in`, `sk-shimmer`) |
| Sitios de animación JS (motion/react + WAAPI) | 12 (ver 1c) |
| Variables CSS de movimiento (`--dur-*`, `--ease-*`) | **0 — no existen** |

### 1b. Transiciones CSS (selector | archivo:línea | propiedad | duración | easing)

| Selector | Ubicación | Propiedad | Duración | Easing |
|---|---|---|---|---|
| `body` | globals:84 | background, color | 220ms | bezier(0.16,1,0.3,1) |
| `.icon-btn` | globals:228 | background | 150ms | bezier(0.2,0,0,1) |
| `.segmented button` | globals:263 | **all** | 180ms | bezier(0.16,1,0.3,1) |
| `select` | globals:406 | border-color | 150ms | bezier(0.2,0,0,1) |
| `button.dp-trigger` | globals:446 | border-color | 150ms | bezier(0.2,0,0,1) |
| `button:where(:not([class*="ws-"]))` | globals:679 | background / transform | 150ms / **90ms** | bezier(0.2,0,0,1) / ease-out |
| `.chip` | globals:776 | **all** | 150ms | bezier(0.2,0,0,1) |
| `.metric` | globals:883 | transform, box-shadow | 180ms | bezier(0.16,1,0.3,1) |
| `.row` | globals:936 | border-color | 180ms | bezier(0.16,1,0.3,1) |
| `.row-main` | globals:950 | transform | 180ms | bezier(0.16,1,0.3,1) |
| `.chevron` | globals:1046 | transform | 240ms | bezier(0.16,1,0.3,1) |
| `button.cal-cell` | globals:1272 | transform, box-shadow, border-color | 150ms | bezier(0.16,1,0.3,1) |
| `button.mx-cell` | globals:1440 | transform, box-shadow, border-color | 140ms | bezier(0.16,1,0.3,1) |
| `.ws-token` | workspace:157 | background, color | 120ms | ease-out |
| `.ws-preset` | workspace:351 | background, color | 120ms | ease-out |
| `.ws-icon-btn` | workspace:372 | background, color / transform | 120ms / **100ms** | ease-out |
| `.ws-tab` | workspace:653 | background | 120ms | ease-out |
| `.rank-weights summary::before` | workspace:1261 | transform | 120ms | ease-out |
| `.ws-item-x` | workspace:1384 | opacity, background | 120ms | ease-out |
| `.qb-option` | workspace:1509 | background | 120ms | ease-out |
| `.pc-bar` | workspace:2420 | **width** | 300ms | **ease** (única en el sistema) |
| `.ws-resizer::after` | workspace:2579 | opacity / transform | 160ms / 220ms | ease-out / bezier(0.16,1,0.3,1) |
| `.ws-token` (reorder) | workspace:2708 | transform / background | 120ms / 120ms | bezier(0.16,1,0.3,1) / ease-out |
| `.ws-tabs-bar` | workspace:2767 | background, border-color | 160ms | ease-out |

### 1c. Animaciones CSS (keyframe | duración | easing | ubicación)

| Keyframe | Duración | Easing | Selectores (archivo:línea) |
|---|---|---|---|
| `dpIn` | 160ms / 180ms | bezier(0.16,1,0.3,1) | `.dp-pop` globals:482; `.filters-more` globals:626 |
| `fade` | 220ms | bezier(0.16,1,0.3,1) | `.empty` globals:846 |
| `rise` | 340ms | bezier(0.16,1,0.3,1) | `.row` globals:935 |
| `expand` | 300ms | bezier(0.16,1,0.3,1) | `.row-expanded` globals:1054 |
| `cellIn` | 260ms | bezier(0.16,1,0.3,1) | `.cal-cell` globals:1267 |
| `shimmer` | 1.15s | linear | `.skel` globals:1543 |
| `pop` | 160ms / 180ms ×3 | bezier(0.16,1,0.3,1) | `.ws-popover` workspace:394; `.ws-undo` :1412; `.fr-reorder` :2693; `.kb-dialog` :3060 |
| `ws-pulse` | 1s ×4 | ease-in-out | `.ws-activity-dot` :307; `.ws-rail-icon[data-busy]::after` :559; `.cp-activity-dot` :931; `.rr-dot[data-live]` :2444 |
| `ws-slide-in` | 220ms | bezier(0.16,1,0.3,1) | copiloto overlay workspace:606 |
| `ws-proposal-in` | 260ms | bezier(0.16,1,0.3,1) | `.ws-proposal` workspace:996 |
| `qb-spin` | 900ms | linear | `.qb-spin` workspace:1996 |
| `ws-panel-in-r` / `-l` | 240ms | bezier(0.16,1,0.3,1) | pestañas workspace:2604/2606 |
| `ws-land` | 360ms | bezier(0.16,1,0.3,1) | `.is-landed` workspace:2649 |
| `qb-new` | 900ms | ease-out | `.qb-item[data-new]` workspace:2660 |
| `ws-cell-in` | 260ms | bezier(0.16,1,0.3,1) | `button.mx-cell[class*="heat-"]` workspace:2669 |
| `fade-in` | 160ms / 140ms | ease-out | `.sheet-scrim` :2887; `.kb-scrim` :3049 |
| `sk-shimmer` | 1.4s | ease-in-out | `.sk` workspace:3002 |

### 1d. Uso de motion/react en TSX (todos verificados)

| API | Ubicación | Qué anima |
|---|---|---|
| `MotionConfig reducedMotion="user"` | Cotizador.tsx:245 | envuelve TODA la app (incl. MobileShell) |
| `useSpring` ×2 | Cotizador.tsx:218-219 | anchos de paneles → `grid-template-columns` (useMotionTemplate :228) |
| `useSpring` ×1 | Sheet.tsx:39 | `height` de la hoja móvil (detents) |
| `useTransform` ×2 | Cotizador.tsx:230-231 | posición de los resizers |
| `layout="position"` | QuoteItems.tsx:46, CopilotPane.tsx:242 | reordenado de listas |
| `layoutId` | Workspace.tsx:158, 171 | indicador de pestaña (`spring.snappy`) |
| `AnimatePresence` | QuoteItems.tsx:40, CopilotPane.tsx:238, PriceDigits.tsx:22 | entrada/salida de ítems |
| `useReducedMotion` | Cotizador.tsx:216, Sheet.tsx:37, PriceDigits.tsx:18 | degradar a fundido/jump |
| WAAPI `Element.animate` | fly.ts:47 | fantasma de "Agregar" (transform+opacity, 570ms) |
| Canvas rAF | thinking-orbs (Orb.tsx) | orbes; se pausa con IntersectionObserver + visibilitychange |

### 1e. Los números pedidos

**Duraciones DISTINTAS en CSS: 17** (52 instancias en 49 declaraciones)

| Duración | Frecuencia | Dónde |
|---|---|---|
| 90ms | 1 | globals:680 (transform de botón genérico) |
| 100ms | 1 | workspace:372 (transform icon-btn) |
| 120ms | 8 | workspace (micro-interacciones ws-*) |
| 140ms | 2 | globals:1440, workspace:3049 |
| 150ms | 6 | globals (pantallas viejas: form, chips, calendario) |
| 160ms | 5 | mezcla globals/workspace |
| 180ms | 8 | globals (5) + workspace (3) |
| 220ms | 4 | globals (2) + workspace (2) |
| 240ms | 2 | globals:1046, workspace:2604 |
| 260ms | 3 | globals:1267, workspace:996, 2669 |
| 300ms | 2 | globals:1054, workspace:2420 |
| 340ms | 1 | globals:935 |
| 360ms | 1 | workspace:2649 |
| 900ms | 2 | workspace:1996, 2660 |
| 1s | 4 | workspace (ws-pulse ×4) |
| 1.15s | 1 | globals:1543 |
| 1.4s | 1 | workspace:3002 |

Sumando los tokens TS (motion.ts): visualDurations 250/320/350/420/450ms + fade.in 160ms + fade.out 110ms + reduced 120ms + 2 hardcodeados TSX (180ms, 160ms) → **23 duraciones distintas en todo el sistema**.

**Easings DISTINTOS en CSS: 6**

| Easing | Frecuencia | Uso |
|---|---|---|
| `cubic-bezier(0.16,1,0.3,1)` (expo-out) | 25 declaraciones | dominante en entradas/transform |
| `ease-out` (keyword) | 12 | dominante en micro-interacciones workspace |
| `cubic-bezier(0.2,0,0,1)` | 5 | SOLO globals.css (pantallas viejas) |
| `ease-in-out` | 5 | loops (ws-pulse, sk-shimmer) |
| `linear` | 2 | spinners/shimmer |
| `ease` | 1 | workspace:2420 (pc-bar) |

En TS: mismos valores expo-out + `fade.out [0.4,0,1,1]` + `[0.32,0.72,0,1]` (generado por `cssTransition()`, ver §2) → **8 curvas distintas en el sistema**.

**Valores huérfanos (frecuencia 1): 7** — `90ms`, `100ms`, `340ms`, `360ms`, `1.15s`, `1.4s`, `ease`. Todos son candidatos a consolidación.

**Tokens: ¿motion.ts define? Sí. ¿Cuánto se usa?**

| Capa | Adopción de tokens |
|---|---|
| TSX (motion/react) | **7/9 sitios de timing usan tokens (78%)**. Importan `@/lib/ui/motion`: QuoteItems, PriceDigits, CopilotPane, Cotizador, Sheet, Workspace + fly.ts. Hardcodeados: PriceDigits.tsx:27 (`duration: 0.18`, y el token equivalente `fade.in.duration` es 0.16 — diverge) y QuoteItems.tsx:49 (`duration: 0.16` en exit). |
| CSS | **0/49 declaraciones (0%)**. Ninguna duración/easing pasa por variable o token; todo está inline. |

---

## 2. Inconsistencias cuantificadas

1. **Dos sistemas de diseño conviven, uno por archivo.** globals.css (pantallas: búsqueda, resultados, calendario, matriz) usa 150/180/220/240/340ms con bezier(0.2,0,0,1) y expo-out; workspace.css (shell F-series) usa 120ms ease-out como baseline. Misma clase de interacción, dos dialectos: `.icon-btn` (globals:228, bg 150ms bezier(0.2,0,0,1)) vs `.ws-icon-btn` (workspace:372, bg 120ms ease-out + transform 100ms) — mismo botón, distinta duración Y distinta curva. `.chip` (globals:776, all 150ms) vs `.ws-token` (workspace:157, 120ms) — misma píldora.
2. **Feedback de estado (hover/active sobre bg/color) tiene 8 duraciones distintas: 90, 100, 120, 140, 150, 160, 180, 220ms.** Es la clase de animación más frecuente del sistema.
3. **Entradas de contenido tienen 8 duraciones distintas: 160, 180, 220, 240, 260, 300, 340, 360ms** (+ 5 resortes TS: 250-450ms). Para el ojo son ~3 percepciones diferentes (rápido/normal/contemplado), no 8.
4. **Keyframes duplicados en concepto:** `fade` (globals:122, 220ms) vs `fade-in` (workspace:2890, 160/140ms); `shimmer` (globals:162, 1.15s linear) vs `sk-shimmer` (workspace:3004, 1.4s ease-in-out) — dos sistemas de esqueleto con duración Y easing distintos; `cellIn` (globals:152, scale 0.9→1) vs `ws-cell-in` (workspace:2671, mismo concepto para celdas de streaming). En positivo: `pop` y `dpIn` sí se reutilizan entre archivos (definidos una vez en globals, usados por workspace).
5. **Mismo keyframe, dos duraciones:** `dpIn` corre a 160ms (globals:482) y a 180ms (globals:626); `pop` a 160ms (workspace:394) y 180ms (workspace:1412, 2693, 3060); `fade-in` a 160ms y 140ms.
6. **`cssTransition()` es código puente muerto:** motion.ts:53 genera el equivalente CSS de un token (y tiene test), pero **0 usos en producción** — el puente TS→CSS existe y nunca se conectó.
7. **PriceDigits diverge de su propio token:** importa `fade` pero la entrada hardcodea `0.18` (PriceDigits.tsx:27) cuando `fade.in.duration = 0.16`. Diferencia imperceptible (20ms) pero rompe la regla "un solo lugar para los resortes" que declara el propio motion.ts:2-3.

Lo que YA está bien (no inflado): el lado TS tiene un sistema real y usado — 5 resortes con criterio (estructural sin rebote, rebote solo en lo arrastrable), salidas más cortas que entradas (fade.out 110 < fade.in 160), todo interrumpible (springs con `.set()`/`.jump()`), `reduced()` helper, y MotionConfig global.

---

## 3. Riesgos de performance

| Archivo:línea | Selector/Componente | Propiedad animada | Por qué es caro | Alternativa GPU |
|---|---|---|---|---|
| workspace.css:2420 | `.pc-bar` (PriceChart) | **width** 300ms | re-layout en cada frame; el chart tiene varias barras | `transform: scaleX()` con `transform-origin: left` (ancho fijo = 100%) |
| QuoteItems.tsx:47-49 | `motion.li` | **height, paddingTop, paddingBottom** (enter/exit) + `layout="position"` | layout por frame al agregar/quitar ítems de la cotización; mide en cada frame | truco `grid-template-rows: 0fr→1fr` en wrapper, o medir una vez y animar `transform` + `opacity` |
| Sheet.tsx:83-90 | `motion.section` (hoja móvil) | **height** (spring por detent) | layout por frame en móvil | aceptable: solo móvil, la física de detents requiere altura real; alternativa (translateY + clip) cambia el feel |
| Cotizador.tsx:284 | `motion.div .ws-body` | **grid-template-columns** (px springs) | layout+paint por frame durante abrir/cerrar/redimensionar paneles | intencional y acotado (comentario en :214-215: Chrome no interpola `1fr`); alternativa sin animar columnas = salto seco |
| globals.css:883 | `.metric` | box-shadow 180ms | box-shadow no se compone: repinta el card cada frame | animar `opacity` de un `::after` con la sombra final |
| globals.css:1272 | `button.cal-cell` | box-shadow 150ms | ídem, sobre una grilla 7×N de celdas | ídem |
| globals.css:1440 | `button.mx-cell` | box-shadow 140ms | ídem, matriz de días (superficie grande) | ídem |
| globals.css:263 | `.segmented button` | **transition: all** | anima cualquier propiedad que cambie, incl. layout si se toca el CSS | enumerar: `background, color, box-shadow` |
| globals.css:776 | `.chip` | **transition: all** | ídem | ídem |
| globals.css:1543 / workspace.css:3002 | `.skel` / `.sk` | background-position (shimmer infinito) | repintado continuo mientras carga | mover un `::after` con gradiente vía `transform: translateX` (compositor); costo actual bajo (gradiente chico), es el patrón estándar |

**Blur / Liquid Glass (F8) — veredicto: BIEN acotado.** Exactamente 2 niveles y justificados: `blur(16px) saturate(160%)` solo en `.glass-l3[data-stuck]` (barra de pestañas sobre contenido que scrollea, workspace.css:2778) y `blur(24px) saturate(170%)` solo en el grupo de flotantes `.glass-l4/.ws-popover/copiloto overlay/.fr-reorder` (:2788). Regla "nunca vidrio sobre vidrio" aplicada (:2800-2806, `backdrop-filter: none` anidado). Fallbacks correctos: `@supports not` (:2809) y `prefers-reduced-transparency` (:2818) → superficie sólida. No hay blur decorativo sobrante.

**will-change: 1 uso en todo el sistema** (workspace.css:2646, fantasma volador de fly.ts) — correcto porque es un elemento efímero. No es "ausente = jank" aquí: la mayoría de las animaciones son de 120-260ms sobre elementos chicos. Candidatos menores si se busca eliminar todo jank: `.ws-tab-ind` (layoutId, spring continuo al cambiar pestaña) y `.is-landed`.

**Listeners:** `resize` sin throttle en Cotizador.tsx:42 (useViewportWidth → re-render del árbol raíz en cada evento de resize) y Sheet.tsx:23 — menor, un rAF-throttle lo resolvería. El `onScroll` de Workspace.tsx:183-186 es ejemplar: solo compara umbral y hace `setState` condicional (nunca por tick). No hay `requestAnimationFrame` manual fuera de thinking-orbs, que se pausa solo con IntersectionObserver + visibilitychange (verificado en su dist).

---

## 4. Huecos de reduced-motion

**Cobertura existente (verificada):**

| Bloque | Ubicación | Qué apaga |
|---|---|---|
| Universal `*, *::before, *::after` | workspace.css:2730-2736 | `animation-duration: 1ms !important`, `animation-iteration-count: 1 !important`, `transition-duration: 1ms !important` — como ambos CSS se importan globales (layout.tsx:3-4), esto cubre TODO el documento, incl. globals.css |
| Específico | workspace.css:818-827 | `animation: none` en `.ws-activity-dot` y `.ws-rail-icon[data-busy]::after`; 1ms en overlay del copiloto y `.ws-popover` |
| Específico | workspace.css:3030 | `animation: none` en `.sk` (esqueleto) |
| JS | Cotizador.tsx:245 `MotionConfig reducedMotion="user"` | desactiva animaciones transform/layout de TODOS los `motion.*` (queda opacity) |
| JS | Cotizador.tsx:221,225 + Sheet.tsx:44 | `useReducedMotion` → `.jump()` (sin spring) |
| JS | PriceDigits.tsx:18,26,28 | `useReducedMotion` → sin desplazamiento Y, solo fundido |
| JS | fly.ts:31 | guard `matchMedia("(prefers-reduced-motion: reduce)")` antes del WAAPI |
| Lib | thinking-orbs dist/index.es.js:51-52 | orbe pinta un cuadro estático con reduce |

**Huecos DUROS (animación sin ninguna cobertura): 0.** La regla universal + MotionConfig + guards cubren el 100% del censo de la Tarea 1.

**Inconsistencias de cobertura (blandas, 4):**

| Animación sin cobertura específica | archivo:línea | Situación |
|---|---|---|
| Los 7 keyframes + 13 transiciones de globals.css | globals.css (todo el archivo) | globals.css tiene **0 bloques propios** de reduced-motion; su cobertura depende 100% de que workspace.css (otro archivo) esté importado después. Acoplamiento frágil: si alguien usa globals.css sin workspace.css, nada se apaga. |
| `.cp-activity-dot` y `.rr-dot[data-live]` | workspace.css:931, 2444 | Los 3 puntos pulsantes son el mismo patrón visual, pero solo `.ws-activity-dot` (:819) recibe `animation: none` explícito; los otros dos quedan en el clamp genérico de 1ms. Resultado visual similar, regla inconsistente. |
| `.skel` (globals) vs `.sk` (workspace) | globals:1543 vs workspace:3030 | Dos sistemas de esqueleto: `.sk` se apaga con `animation: none`, `.skel` solo recibe el clamp 1ms (corre 1ms×1 y queda estático — aceptable, pero tratamiento distinto para el mismo UI). |
| Clamp 1ms ≠ 0ms | workspace.css:2732-2734 | Las transiciones siguen "disparando" a 1ms. Cumple WCAG 2.3.3; es una decisión deliberada común. Solo registrar. |

---

## 5. Veredicto: ¿hace falta un motion system centralizado?

**Sí — pero la mitad que falta es la de CSS, no la de TS.**

Evidencia numérica:
- El lado TS **ya tiene** un sistema centralizado (`src/lib/ui/motion.ts`: 5 resortes + fades + `reduced()` + `cssTransition()`) con 78% de adopción y cobertura de reduced-motion al 100% (MotionConfig + guards). Ese sistema está bien: no hay que reemplazarlo, hay que terminar de adoptarlo (2 hardcodeos: PriceDigits.tsx:27, QuoteItems.tsx:49).
- El lado CSS **no tiene ninguno**: 49/49 declaraciones hardcodean duración y easing, 0 variables de movimiento existen, y el puente diseñado para esto (`cssTransition()`) tiene 0 usos en producción. Resultado: **17 duraciones distintas y 6 easings en CSS (23 y 8 contando TS)**, con 7 valores huérfanos, 8 duraciones distintas para la misma clase de interacción (feedback de estado 90-220ms) y 2 dialectos por archivo (globals 150-220ms/bezier(0.2,0,0,1) vs workspace 120ms/ease-out).
- Duplicación estructural: 3 pares de keyframes equivalentes (fade/fade-in, shimmer/sk-shimmer, cellIn/ws-cell-in) y 3 keyframes compartidos con dos duraciones cada uno (dpIn, pop, fade-in).

Un sistema centralizado para el CSS (variables `--dur-*`/`--ease-*` generadas desde los tokens de motion.ts, vía el `cssTransition()` que ya existe y está muerto) colapsaría las 17 duraciones a ~5-6 valores y los 6 easings a 2-3, eliminaría los huérfanos y unificaría el dialecto globals/workspace. El costo de no hacerlo es el que ya se ve: cada pantalla nueva hereda el dialecto del archivo que copia.

No hace falta: nuevo sistema TS, ni tocar Liquid Glass (blur bien acotado con fallbacks), ni reducir-motion adicional (cobertura 0 huecos duros).
