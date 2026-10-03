# Auditoría de Motion, Animaciones, Interacciones y Fluidez
## Cotizador Travel One — 2026-09-18

> Estado: **borrador del lead**. Las secciones marcadas `[PENDIENTE AUDIT-A]` y `[PENDIENTE AUDIT-B]` se completan al integrar los reportes de Antigravity (superficies/overlays/botones) y OpenCode (performance/consistencia).

---

# 1. Resumen ejecutivo

El diagnóstico del usuario ("al agrandar ventanas no hay transición, el hover no comunica nada, todo aparece de golpe") es **correcto pero incompleto en su causa**. La investigación del código desmiente la hipótesis intuitiva de que "al proyecto le falta motion".

**Lo que realmente pasa:** el proyecto ya tiene un motion system bien diseñado (`src/lib/ui/motion.ts`, commit `ui-f7`) con springs sin rebote, tokens de fade, helper de reduced-motion y conversión a bezier CSS. El problema es de **cobertura, no de diseño**:

| Métrica | Valor real | Lectura |
| --- | --- | --- |
| Componentes que importan los tokens | **6 de 33** (18%) | El sistema quedó confinado al shell |
| Líneas del núcleo de producto sin ningún `motion.*` | **2.362** | FlightResults, HotelResults, DiscoveryGrid, FlightMatrix, FlightCalendar, ResearchResults, ScoringPanel, PriceChart, GridInsight |
| Reglas `:hover` en CSS | **48** | … de las cuales solo ~7 tienen `transition` |
| Easings distintos | **2** | Disciplina alta (32× `0.16,1,0.3,1`, 6× `0.2,0,0,1`) |
| Duraciones distintas | **~15** | Racimo 120/140/150/160/180ms haciendo lo mismo |

**La forma del problema es un producto de dos velocidades.** El *shell* (Copiloto, Workspace, Cotización, Sheet móvil, el "fantasma" que vuela al total) tiene craft alto y usa springs interrumpibles. El *núcleo de datos* — que es exactamente donde el vendedor pasa el día — es CSS plano con `@keyframes` no interrumpibles, o directamente nada.

Esa asimetría es lo que produce la sensación de inacabado: el usuario percibe el contraste entre zonas pulidas y zonas muertas dentro de la misma pantalla.

## Dos hipótesis que la evidencia descartó

Se documentan porque evitan trabajo inútil:

1. **"Falta un motion system."** Falso. Existe y es bueno. La acción correcta es *propagarlo*, no diseñar otro. Rediseñarlo sería tirar trabajo bueno.
2. **"La accesibilidad de movimiento está rota."** Falso. `workspace.css:2730` aplica `*{animation-duration:1ms!important}` y se importa **después** de `globals.css` (`layout.tsx:3-4`), por lo que cubre todo el CSS del proyecto; y `<MotionConfig reducedMotion="user">` (`Cotizador.tsx:245`) cubre todo el árbol de Motion. **La cobertura de `prefers-reduced-motion` es completa** — mejor que en la mayoría de los proyectos. No requiere trabajo.

---

# 2. Estado actual — inventario técnico

- **Framework:** Next.js 15.5.23 (App Router), React 19, TypeScript 5.7.
- **Estilos:** CSS plano en dos hojas — `globals.css` (~1.550 líneas, núcleo de datos) y `workspace.css` (~3.030 líneas, shell de 3 zonas). Sin Tailwind ni CSS-in-JS.
- **Librería de animación:** `motion` 13.2.0 (Motion for React). No hay GSAP, Lottie ni Framer Motion legacy.
- **Tokens de motion:** `src/lib/ui/motion.ts` — 5 springs (`snappy` .25s, `default` .35s, `panel` .42s, `sheet` .32s bounce .15, `fly` .45s bounce .1), `fade.in/out` asimétrico (160/110ms), `EASE_OUT = [0.16,1,0.3,1]`, helper `reduced()` y `cssTransition()`.
- **WAAPI:** sí, `src/lib/ui/fly.ts` (`flyToQuote`) — el fantasma que viaja al total.
- **View Transitions:** **no hay ninguna**. Cero `viewTransitionName`, cero `startViewTransition`, sin flag en `next.config.ts`.
- **Rutas:** `/` (workspace, donde ocurre todo el trabajo), `/cotizaciones` (listado), `/cotizacion/[id]` (vista cliente), `/configuracion`.

## Lo que YA está bien resuelto (no tocar)

Documentarlo importa tanto como los hallazgos: evita "arreglar" cosas que funcionan.

| Elemento | Evidencia | Por qué está bien |
| --- | --- | --- |
| Tokens de movimiento | `lib/ui/motion.ts` | Springs sin rebote para lo estructural, rebote solo en lo que se lanza con la mano, salidas más cortas que entradas, interrumpibles |
| Fantasma "Agregar → total" | `lib/ui/fly.ts`, `QuotePane.tsx:15` | Arco con elevación, escala decreciente, WAAPI. Comunica el destino del ítem |
| Reduced motion | `workspace.css:2730`, `Cotizador.tsx:245` | Cobertura total, CSS + JS |
| Hover de celdas (calendario/matriz) | `globals.css:1276`, `globals.css:1444` | `translateY(-2px)` + sombra + borde, con transición. Es el patrón correcto |
| Disciplina de easing | 2 curvas en todo el proyecto | Muy por encima del promedio |

---

# 3. Hallazgos — núcleo del cotizador (frente del lead)

## P0-1 · Cascada de entrada sin techo en resultados
**Evidencia:** `FlightResults.tsx:478` y `HotelResults.tsx:178`
```jsx
<div key={f.id} className={`row ...`} style={{ animationDelay: `${idx * 45}ms` }}>
```
`.row` dispara `animation: rise 340ms` (`globals.css:935`). El retraso es 45 ms × índice **sin tope**, y no hay límite de resultados renderizados.

**Costo real:** con 20 vuelos la última fila entra a los **1,24 s**; con 40, a **2,14 s**; con 60, a **3,04 s**. El usuario percibe la búsqueda como lenta *aunque los datos ya llegaron*. Es la causa más probable de la sensación de "pantalla vacía → de repente aparece todo": no aparece todo junto, aparece durante tres segundos.

**Agravante — re-animación:** `rise` es un `@keyframes`, no una `transition`. Los keyframes **reinician desde cero y no son interrumpibles** (STANDARDS.md §Interruptibility). Como `filterAndSortFlights` reordena el array (`FlightResults.tsx:144`) y el `key` es `f.id`, al cambiar un filtro React reordena los nodos y la cascada **se vuelve a ejecutar completa**. Filtrar cuesta otros 2-3 s de animación.

**Propuesta:** tope del stagger en 8 filas (`Math.min(idx, 8) * 24ms` → máx 192 ms) y migrar `rise` de keyframes a `transition` + `@starting-style` para que sea interrumpible. El stagger debe comunicar orden de llegada, no ser una espera.

## P0-2 · La expansión de detalle abre en 300ms y cierra en 0ms
**Evidencia:** `FlightResults.tsx:526`
```jsx
{isOpen && (<div className="row-expanded">   // ← desmontaje inmediato
```
`.row-expanded` tiene `animation: expand 300ms` (`globals.css:1054`), con un `clip-path` bien pensado. Pero al cerrar, React desmonta el nodo sin transición de salida: **el detalle desaparece de golpe**.

Es el patrón clásico de brusquedad — entrada cuidada, salida seca. El usuario lo percibe como que la interfaz "se traga" el contenido.

**Propuesta:** `AnimatePresence` con salida más corta que la entrada (300 ms entra / ~180 ms sale, consistente con `fade` del token system).

## P0-3 · Selección de vuelo sin transición perceptible
**Evidencia:** `globals.css:939` — `.row.selected` cambia `border-color` y `background`. `.row` (`:936`) transiciona ambas en 180 ms, así que técnicamente hay transición… pero el cambio es solo cromático.

Seleccionar un vuelo es **la decisión más importante del flujo** y se siente igual que pasar el mouse. No hay confirmación física: ni elevación, ni escala, ni acuse del click.

**Propuesta:** sumar feedback de presión (`scale(0.985)` en `:active`, 140 ms) y elevación sostenida en el estado seleccionado. Criterio: "el sistema registró tu decisión", no decoración.

## P0-4 · El núcleo de datos no usa el motion system
**Evidencia:** 9 componentes, 2.362 líneas, cero `motion.*` / `AnimatePresence`:
`FlightResults` (655), `DiscoveryGrid` (346), `ScoringPanel` (305), `ResearchResults` (304), `HotelResults` (234), `FlightCalendar` (211), `FlightMatrix` (179), `GridInsight` (71), `PriceChart` (57).

Consecuencia: todo cambio de contenido en estas superficies es un corte duro. Aparecen y desaparecen filtros, insights, paneles de scoring y resultados de research sin ninguna continuidad.

## P1-1 · `shimmer` anima `background-position` (repaint infinito)
**Evidencia:** `globals.css:1543` — `animation: shimmer 1.15s linear infinite` sobre `background-position` (`:162`).

`background-position` no es compositable: fuerza **paint continuo mientras el skeleton está en pantalla**, justo durante la búsqueda, que es cuando el hilo principal ya está ocupado parseando resultados. Contradice la regla de animar solo `transform`/`opacity`.

**Propuesta:** reemplazar por un pseudo-elemento con gradiente y `transform: translateX()`. Mismo efecto visual, compositable.

## P1-2 · Inconsistencia de duración en elementos equivalentes
`button.cal-cell` usa 150 ms (`globals.css:1272`) y `button.mx-cell` usa 140 ms (`globals.css:1442`) para el mismo gesto (hover de celda de precio). Diferencia imperceptible pero sintomática de valores copiados a mano.

## P1-3 · Hover ausente en la mayoría de elementos interactivos
48 reglas `:hover` en el CSS, solo ~7 acompañadas de `transition`. El resto conmuta color instantáneamente. Confirma el reporte del usuario. El detalle por componente llega en `[PENDIENTE AUDIT-A]`.

---

# 4. Superficies, overlays, botones e inputs

> Secciones 4.1-4.3 verificadas por el lead. 4.4-4.5 provienen de `AUDIT-A-SUPERFICIES.md` (Antigravity), **filtradas**: se integró solo lo que el lead pudo confirmar leyendo el código. Ver 4.6 para lo descartado.

## 4.1 Botones — el feedback está partido al medio

| Estado | Situación | Evidencia |
| --- | --- | --- |
| `:active` (presión) | **Bien resuelto** | `workspace.css:2699-2719` — `scale(0.97)` 120 ms sobre 8 clases de control, disparado en `pointerdown` |
| `:hover` | **Solo cambia `background`** | `workspace.css:761` (`.ws-btn`), `:773` (`.ws-btn-primary`) |
| `:disabled` | Correcto | `workspace.css:278-282` — `opacity: 0.5` |
| `loading` / `success` / `error` | **No existen como estado visual de botón** | — |

**Esto explica con precisión la queja "el hover no comunica nada":** el botón cambia de tono y se queda inmóvil. En la misma app, las celdas del calendario sí se levantan (`globals.css:1276`, `translateY(-2px)` + sombra + borde). El usuario percibe esa incoherencia aunque no pueda nombrarla.

**Y hay algo peor que "poco": el hover va en la dirección equivocada.** Verificado:

| Variable | Valor (tema claro) | |
| --- | --- | --- |
| `--paper-3` (reposo) | `#ebe8e2` | `workspace.css:16` |
| `--border-strong` (hover) | `#cdcac4` | `globals.css:16` |

**El botón se oscurece al pasar el mouse.** Lo esperado en una interfaz premium es lo contrario: la superficie se ilumina y se eleva ante el puntero, como si reflejara luz. Por eso Antigravity lo describió como "ensuciarse" — no es que el hover sea sutil, es que apunta al lado opuesto. Agravante: `.ws-btn.quiet` (`workspace.css:765`) no define hover propio, así que un botón transparente salta directamente a ese gris.

**P0 · Hover de botón: dirección + elevación.** Propuesta: invertir el sentido (aclarar en tema claro, aclarar en oscuro) y sumar `--lift` (el `translateY(-2px)` que ya se usa en celdas) con `--dur-micro`. No hace falta escala: la presión ya la aporta.

## 4.2 Overlays — escalan desde el centro, no desde el disparador

**Un solo `transform-origin` en todo el proyecto** (`globals.css:1326`). Los popovers, el date picker, el undo y los diálogos entran con `pop` / `dpIn` — `scale(0.97)` + `translateY(-6px)`, valores correctos (el estándar prohíbe `scale(0)`, y acá no se usa) — pero **sin origen anclado al botón que los abrió**.

Estándar aplicable (`review-animations/STANDARDS.md` §Physicality): *"Origin-aware popovers: scale from the trigger, not center. Modals are exempt."*

| Overlay | Archivo:línea | Hoy | Debería |
| --- | --- | --- | --- |
| `.ws-popover` | `workspace.css:394` | `pop` 160 ms, origen centro | Origen en el disparador |
| `.dp-pop` (date picker) | `globals.css:482` | `dpIn` 160 ms, origen centro | Origen en el campo de fecha |
| `.filters-more` | `globals.css:626` | `dpIn` 180 ms, origen centro | Origen en el botón de filtros |
| `.kb-dialog` (atajos) | `workspace.css:3060` | `pop` 180 ms, centro | **Correcto así** — es modal, exento |

**Es la causa técnica de "falta continuidad espacial":** el panel no parece salir del botón, aparece al lado. Corregirlo es barato (una variable CSS por disparador) y de alto impacto perceptual.

**Salida de overlays:** los `@keyframes` solo definen entrada. Al cerrar, los elementos se desmontan sin transición — mismo patrón que el detalle de vuelo (P0-2).

## 4.4 P0 · Desmontaje asimétrico — el patrón más extendido del proyecto

AUDIT-A lo elevó de caso aislado a **patrón sistémico**. Todos estos entran con animación y salen en 0 ms, porque ninguno tiene `AnimatePresence`:

| Overlay | Archivo:línea | Entrada | Salida |
| --- | --- | --- | --- |
| `ShortcutsDialog` | `ShortcutsDialog.tsx:25` (`if (!open) return null`) | 180 ms | **0 ms** |
| Scrim del Sheet móvil | `Sheet.tsx:82` | 160 ms | **0 ms** |
| Popovers del TopBar (moneda, info, ajustes) | `TopBar.tsx:171, 387` | 160 ms | **0 ms** |
| `IntentEditor` | `IntentEditor.tsx:112` | 160 ms | **0 ms** |
| Date picker | `DateField.tsx:118` | 160 ms | **0 ms** |
| Barra de cotización móvil | `MobileShell.tsx:128` | 200 ms | **0 ms** |

Sumados al detalle de vuelo (§3 P0-2), son **7 superficies** con el mismo defecto. La descripción de Antigravity es acertada: *"emerge suavemente y se apaga como una lamparita rota"*. Es probablemente el mayor responsable de la sensación de tosquedad, por frecuencia de aparición.

**Propuesta:** un wrapper `<Presence>` reutilizable con `fade.out` (110 ms, ya en los tokens). Un solo componente resuelve las 7.

## 4.5 P1 · Feedback de presión anulado o ausente

| Elemento | Archivo:línea | Problema |
| --- | --- | --- |
| Flechas de mes del calendario | `globals.css:517-519` | `button.dp-nav:active { transform: none }` — **el feedback está explícitamente anulado** |
| `.ws-icon-btn` | `workspace.css:379` vs `:2711` | **Conflicto real:** declara `scale(0.94)` y luego `scale(0.97)` para el mismo elemento. Gana el segundo por cascada; el primero es código muerto que engaña al lector |
| `.ws-rail-btn` | `workspace.css:535` | Tiene hover (`background` + `color`) pero **no define `:active`**: el clic en el riel no se acusa |

## 4.6 Inputs y formularios — el estado que más se repite, sin transición

| Elemento | Archivo:línea | Problema |
| --- | --- | --- |
| `.ws-field input:focus` | `workspace.css:260` | Cambia `box-shadow` (anillo doble) **sin `transition`**: el foco aparece de golpe. Es el estado más frecuente de un formulario |
| `input, select` (globals) | `globals.css:406` | Transiciona solo `border-color` 150 ms; **no hay halo de foco**. Dos tratamientos distintos del mismo estado según el archivo |
| Validación `[data-missing]` | `TripBrief.tsx:95` / `workspace.css:2349` | El borde y el fondo pasan a rojo **en 0 ms**: destello súbito |
| Alerta de fechas faltantes | `SearchForm.tsx:498` | Monta sin transición y **empuja** el botón de búsqueda hacia abajo |
| Acordeón "Opciones avanzadas" | `SearchForm.tsx:463` | `{showAdvanced && ...}` — aparece instantáneo y desplaza el contenido inferior |
| Cambio de mes en el calendario | `DateField.tsx:160` | Reemplaza la matriz de días sin transición |

**Patrón común:** los errores y los cambios de estado *irrumpen*. En una herramienta donde el vendedor completa formularios todo el día, un error que aparece de golpe y además mueve el botón que estaba por presionar es fricción real, no un detalle estético.

**Propuesta:** `transition` en el `box-shadow` del foco (`--dur-micro`), y entrada con fundido corto para errores y acordeones. El desplazamiento de layout se evita reservando el espacio, no animando `height`.

## 4.7 Hallazgos de AUDIT-A descartados tras verificación

Se documentan para que no reingresen al backlog:

| Afirmación | Verificación | Veredicto |
| --- | --- | --- |
| "Spring `stiffness: 380, damping: 32`" | `Cotizador.tsx:217` usa `bounce` + `visualDuration`, no física tradicional | **Incorrecto** |
| "`.ws-rail-btn` hover sin feedback" | `workspace.css:535-538` cambia `background` y `color` | **Incorrecto** (lo que falta es `:active`) |
| "Layout thrashing severo (P0)" en columnas y Sheet | Decisión documentada en `Cotizador.tsx:214-215` (Chrome no interpola `1fr`); AUDIT-B la evaluó como aceptable y acotada | **Sobredimensionado** — se mantiene como nota, no como P0 |
| "`transform: none !important`" en `dp-nav` | No lleva `!important` | **Impreciso** (el problema de fondo sí existe) |

## 4.3 Superficies que cambian de tamaño — ya están animadas

Contradice la queja inicial, y es importante: las columnas del workspace **sí** usan springs (`Cotizador.tsx:218-228`, `useSpring` + `useMotionTemplate` sobre `grid-template-columns`).

```js
// Cotizador.tsx:221
if (drag?.pane === "copilot" || reduceMotion) copilotSpring.jump(copilotW);
```

`jump()` va al valor final sin animar. Con `prefers-reduced-motion` activo, **las columnas saltan siempre — por diseño**. Ver §12 (Factor ambiental).

---

# 5. Performance y consistencia cuantificada

> Fuente: `AUDIT-B-PERF-CONSISTENCIA.md` (OpenCode, censo exhaustivo). Las tres afirmaciones de mayor consecuencia fueron verificadas de forma independiente por el lead.

## 5.1 El número que define el trabajo

| Capa | Sistema de tokens | Adopción | Duraciones distintas |
| --- | --- | --- | --- |
| **TypeScript** (`motion/react`) | Existe (`lib/ui/motion.ts`) | **78 %** (7/9 sitios) | Controladas: 5 springs + 2 fades |
| **CSS** | **No existe** | **0 %** (0/49 declaraciones) | **17** |

Esa asimetría es la explicación estructural del problema. **49 declaraciones animadas en CSS, 0 pasan por un token.**

## 5.2 El puente diseñado que nunca se conectó

Hallazgo de mayor valor del reporte, verificado por el lead:

`motion.ts:53` define `cssTransition()`, una función que convierte un token de spring en su equivalente bezier para CSS. **Tiene test** (`motion.test.ts:22-23`) y **cero usos en producción**.

El puente TS→CSS fue diseñado, probado… y nunca enchufado. Por eso el CSS quedó a la deriva mientras el TS se mantenía ordenado. No hay que inventar la solución: hay que conectar la que ya existe.

## 5.3 Dos dialectos conviviendo, uno por archivo

| Interacción equivalente | `globals.css` (pantallas) | `workspace.css` (shell) |
| --- | --- | --- |
| Botón de ícono | `.icon-btn` — 150 ms, `bezier(0.2,0,0,1)` | `.ws-icon-btn` — 120 ms, `ease-out` + transform 100 ms |
| Píldora / chip | `.chip` — `all` 150 ms | `.ws-token` — 120 ms |
| Esqueleto | `.skel` — shimmer 1.15 s `linear` | `.sk` — shimmer 1.4 s `ease-in-out` |

Mismo componente conceptual, distinta duración **y** distinta curva. Consecuencia práctica: **cada pantalla nueva hereda el dialecto del archivo que copia.**

Refuerzos: 8 duraciones distintas (90-220 ms) para la misma clase de interacción (feedback de estado); 3 keyframes usados con dos duraciones cada uno (`dpIn` 160/180, `pop` 160/180, `fade-in` 160/140); 3 pares de keyframes duplicados en concepto; 7 valores huérfanos (frecuencia 1).

## 5.4 Riesgos de performance confirmados

| Archivo:línea | Qué anima | Por qué es caro | Alternativa |
| --- | --- | --- | --- |
| `workspace.css:2420` | `.pc-bar` → **`width`** 300 ms | Re-layout por frame, varias barras a la vez | `transform: scaleX()` con `transform-origin: left` |
| `QuoteItems.tsx:47-49` | **`height` + `padding`** en enter/exit | Layout por frame al agregar/quitar ítems de la cotización | `grid-template-rows: 0fr→1fr`, o medir una vez y animar `transform` |
| `globals.css:883, 1272, 1440` | `box-shadow` (metric, cal-cell, mx-cell) | No se compone; repinta en grillas de muchas celdas | Animar `opacity` de un `::after` con la sombra final |
| `globals.css:263, 776` | **`transition: all`** | Anima propiedades no previstas, incluidas las de layout | Enumerar propiedades explícitamente |

**Casos evaluados y aceptados** (no son deuda): las columnas del shell animan `grid-template-columns` porque Chrome no interpola `1fr` — está documentado en el código (`Cotizador.tsx:214-215`) y la alternativa es un salto seco. La hoja móvil anima `height` porque la física de detents lo requiere.

## 5.5 Dos veredictos que contradicen expectativas

**Liquid Glass: bien acotado, no tocar.** Exactamente 2 niveles de blur, ambos justificados (barra de pestañas pegada + flotantes). Regla "nunca vidrio sobre vidrio" aplicada explícitamente (`workspace.css:2800-2806`). Fallbacks correctos con `@supports not` y `prefers-reduced-transparency`. No hay blur decorativo sobrante.

**Reduced motion: 0 huecos duros.** Confirma el hallazgo del lead. La regla universal + `MotionConfig` + guards cubren el 100 % del censo. Quedan 4 inconsistencias blandas (la más relevante: `globals.css` no tiene bloque propio y depende de que `workspace.css` se importe después — acoplamiento frágil, no bug).

---

# 6. View Transitions — dónde sí y dónde no

**Contexto decisivo:** el producto es efectivamente **mono-ruta**. Todo el trabajo del vendedor ocurre dentro de `/` con estado local (pestañas, paneles, expansión). Las otras tres rutas son periféricas.

Esto invierte la recomendación habitual: **las route transitions aportan poco acá**, porque el usuario casi no navega entre rutas durante su trabajo real.

| Caso | ¿View Transitions? | Razón |
| --- | --- | --- |
| `/cotizaciones` → `/cotizacion/[id]` | **Sí — único caso fuerte** | Shared element real: la tarjeta de la cotización se expande al documento. Es navegación genuina entre rutas con un elemento compartido identificable (`cotizaciones/page.tsx:85`) |
| Cambio de pestaña en Workspace | **No** | Es estado local, no navegación. `AnimatePresence` + springs (ya disponibles) lo resuelven mejor y con más control |
| Expansión de fila de resultado | **No** | Ocurre decenas de veces por sesión. STANDARDS.md: frecuencia alta → menos animación, no más. Un VT acá se sentiría pesado |
| Rail → normal → wide del Copiloto | **No** | Necesita ser interrumpible y reversible a mitad de camino; los springs de Motion ya lo hacen, VT no |
| Resultados que llegan / se filtran | **No** | Cambio de contenido en lista, no de vista. Corresponde `AnimatePresence` con `layout` |

**Conclusión:** instalar View Transitions para un solo caso periférico no justifica la complejidad. Se propone como **P2**, no como fase temprana. Contradice la expectativa inicial, pero es lo que sostiene la evidencia.

---

# 7. Motion system — propagar, no rediseñar

El sistema existente es correcto. Se propone **extenderlo**, no reemplazarlo:

## 7.1 Consolidar duraciones (CSS)
Del racimo actual de ~15 valores a 4 tokens, mapeados a lo que ya se usa:

| Token | Valor | Reemplaza | Uso |
| --- | --- | --- | --- |
| `--dur-micro` | 120 ms | 120/140 | Hover, cambio de color, feedback de presión |
| `--dur-fast` | 180 ms | 150/160/180 | Estados, selección, tooltips |
| `--dur-normal` | 260 ms | 220/240/260 | Expansión, dropdowns, entrada de celdas |
| `--dur-slow` | 340 ms | 300/340/360 | Superficies, paneles, overlays |

Respaldo (STANDARDS.md §Duration): presión 100-160 ms, tooltips 125-200 ms, dropdowns 150-250 ms, modales 200-500 ms, y **UI por debajo de 300 ms** salvo superficies grandes.

## 7.2 Easing — ya está bien
Mantener las 2 curvas. Exponerlas como `--ease-out` y `--ease-in-out` para eliminar los 38 literales repetidos.

## 7.3 Corrección tras AUDIT-B
El feedback de **presión ya existe** y está bien: `scale(0.97)` a 120 ms sobre 8 clases de control (`workspace.css:2699-2719`), aplicado en `:active`. No hay que agregarlo — hay que extenderlo a las filas de resultados, que quedaron fuera.

Lo que falta nombrar:
- `--lift: translateY(-2px)` — ya se usa de hecho en celdas y `.row-main`; falta tokenizarlo y llevarlo a los botones, que hoy solo cambian `background`.

## 7.4 Mecanismo de propagación (no inventar nada)
`cssTransition()` (`motion.ts:53`) ya convierte tokens TS en bezier CSS, y tiene test. Está sin usar. La vía correcta es **conectarlo**: emitir las variables `--dur-*` / `--ease-*` desde los tokens que ya existen, en lugar de mantener dos fuentes de verdad. Así el CSS hereda las decisiones del sistema TS y desaparecen los dos dialectos.

---

# 8. Qué NO animar

Sección deliberada. Animar de más es el modo de fallo más común de este tipo de trabajo.

| Elemento | Por qué no |
| --- | --- |
| Atajos de teclado (⌘K, navegación por teclado) | STANDARDS.md: acciones que se repiten cientos de veces al día nunca se animan — se sienten lentas |
| Cambio de pestaña dentro del Workspace | Alta frecuencia. Un fundido de 120 ms como máximo; nada de desplazamientos |
| Tipeo en inputs / validación en vivo | El feedback debe ser instantáneo; animarlo introduce latencia percibida |
| Actualización de precios en la grilla | Ya resuelto por `PriceDigits`. No agregar movimiento adicional |
| Skeletons | Ya existen y tienen la forma real del contenido (`ui-f11`). Solo corregir el `shimmer` costoso |
| Scroll (parallax, reveal on scroll) | Es una herramienta de trabajo, no una landing. El scroll debe ser directo y predecible |

---

# 9. Matriz de animaciones

`[Se completa al integrar AUDIT-A y AUDIT-B]`

| Elemento | Archivo:línea | Trigger | Estado actual | Problema | Propuesta | Duración | Easing | Prioridad |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Fila de resultado | `FlightResults.tsx:478` | Llegada de datos | `rise` escalonado 45 ms×N sin tope | Última fila a 2-3 s; se re-anima al filtrar | Tope 8 filas × 24 ms + `transition` interrumpible | 260 ms | `--ease-out` | **P0** |
| Detalle de vuelo | `FlightResults.tsx:526` | Expandir/colapsar | Entra 300 ms, sale 0 ms | Desaparición seca | `AnimatePresence`, salida 180 ms | 300/180 ms | `--ease-out` | **P0** |
| Fila seleccionada | `globals.css:939` | Click en vuelo | Solo cambio de color | La decisión clave no se acusa | `scale(0.985)` en press + elevación sostenida | 140 ms | `--ease-out` | **P0** |
| Skeleton shimmer | `globals.css:1543` | Búsqueda en curso | `background-position` infinito | Repaint continuo con el hilo ocupado | Pseudo-elemento + `translateX` | 1,15 s | `linear` | **P1** |
| Celda calendario/matriz | `globals.css:1272/1442` | Hover | Correcto, 150 vs 140 ms | Inconsistencia menor | Unificar en `--dur-fast` | 180 ms | `--ease-out` | **P2** |
| Tarjeta cotización → documento | `cotizaciones/page.tsx:85` | Navegación | Corte duro | Único shared element genuino | View Transition | 340 ms | `--ease-in-out` | **P2** |

---

# 10. Riesgos

1. **Sobre-animar el núcleo.** Es una herramienta de uso intensivo: el vendedor ve estas pantallas cientos de veces por día. Movimiento que encanta la primera vez, molesta la número cincuenta. Regla: si se repite mucho, menos animación.
2. **El stagger es una espera disfrazada.** Ya está ocurriendo. Cualquier cascada debe tener tope duro.
3. **Keyframes donde debería haber transiciones.** Los `@keyframes` reinician desde cero. Para listas que se filtran y reordenan, garantizan saltos.
4. **Blur en superficies que se mueven.** `backdrop-filter` durante una transformación es de lo más caro que hay. Verificar que el Liquid Glass no anime junto con las superficies.
5. **Regresión de performance con Motion.** Los atajos `x`/`y`/`scale` de Motion no son acelerados por hardware (STANDARDS.md §Performance); usar el string completo de `transform`.

---

# 11. Factor ambiental — verificar ANTES de implementar

Hay un antecedente documentado en el propio repositorio que condiciona el diagnóstico. `AUDITORIA-DISENO-WORKSPACE.md:35` dice literalmente:

> *"En el equipo de la usuaria, Windows tiene **reducir movimiento** y **transparencia** desactivados: la app respeta eso (sin animaciones, superficies sólidas). Para ver motion y vidrio, activarlos en Configuración de Windows."*

Es el mismo mecanismo que el 2026-09-17 mantenía congelados los orbes de `thinking-orbs` hasta activar los efectos visuales del sistema.

**Si esa configuración sigue desactivada**, estas quejas del brief tienen causa ambiental, no de código:

| Queja del brief | Causa si reduced-motion está activo |
| --- | --- |
| "Al agrandar ventanas no existe una transición" | `Cotizador.tsx:221` — `jump()` en lugar de spring |
| "Muchos estados aparecen/desaparecen de forma brusca" | `workspace.css:2730` — `*{animation-duration:1ms!important}` |
| "Falta profundidad" | `workspace.css:2818` — `prefers-reduced-transparency` → superficies sólidas, sin Liquid Glass |

**Quejas que son reales con o sin esa configuración** (problemas de diseño, no de preferencias):

- Hover de botones sin elevación (§4.1) — el CSS simplemente no lo define.
- Popovers sin `transform-origin` (§4.2) — falta la propiedad.
- Cascada de resultados de hasta 3 s (§3 P0-1) — es un cálculo, no una animación opcional.
- Detalle que cierra sin transición (§3 P0-2) — falta `AnimatePresence`.
- Selección de vuelo sin acuse físico (§3 P0-3).
- Los 17 valores de duración y los dos dialectos (§5).

**Acción requerida antes de la Fase 1:** verificar en Configuración → Accesibilidad → Efectos visuales el estado de *Efectos de animación* y *Efectos de transparencia*, y volver a evaluar la app con ambos encendidos. Sin ese dato, existe el riesgo concreto de implementar animaciones nuevas para resolver algo que el sistema está apagando deliberadamente.

---

# 12. Orden exacto de implementación

Ordenado de **menor riesgo a mayor impacto**. Cada fase es entregable por separado y verificable.

### Fase 0 — Verificación ambiental · riesgo nulo
Comprobar los efectos visuales de Windows (§11) y revisar la app con ambos activos. **Puede eliminar hasta 3 ítems del backlog sin escribir código.** Es el paso de mayor rendimiento por esfuerzo de todo el plan.

### Fase 1 — Conectar el puente TS→CSS · riesgo bajo
Emitir variables `--dur-*` / `--ease-*` desde los tokens existentes usando `cssTransition()` (`motion.ts:53`), que ya está escrita y testeada. Sin cambios visuales: solo deja de haber dos fuentes de verdad. Habilita todo lo demás.

### Fase 2 — Un wrapper que arregla 8 superficies · riesgo bajo, impacto máximo
Componente `<Presence>` reutilizable con `AnimatePresence` + `fade.out` (110 ms, ya en los tokens), aplicado a las 7 superficies de §4.4 más el detalle de vuelo (§3 P0-2).

**Es el mejor retorno del plan:** un solo componente elimina el defecto más extendido del proyecto. Se hace antes que el resto porque no depende de nada y es reversible.

### Fase 3 — Feedback inmediato · riesgo bajo, impacto alto
1. `--lift` en `.ws-btn` / `.ws-btn-primary` (§4.1) — ataca "el hover no comunica nada".
2. `transform-origin` anclado al disparador en popovers y date picker (§4.2).
3. Extender el `scale(0.97)` existente a las filas de resultados (§3 P0-3).
4. Corregir las tres anulaciones de presión (§4.5): quitar el `transform: none` de `dp-nav`, eliminar el `scale(0.94)` muerto de `.ws-icon-btn`, agregar `:active` a `.ws-rail-btn`.
5. `transition` en el `box-shadow` del foco de inputs y fundido corto en errores de validación (§4.6).

Todos cambios de CSS acotados y reversibles. El punto 1 incluye **invertir la dirección del hover** — es un cambio de una variable con impacto perceptual desproporcionado.

### Fase 4 — Los P0 restantes del núcleo · riesgo medio, impacto máximo
1. Topar la cascada en 8 filas × 24 ms y migrar `rise` de `@keyframes` a `transition` interrumpible (P0-1).
2. Elevación sostenida en la fila seleccionada (P0-3).
3. Cross-fade del contenido interno al pasar de `rail` a `normal` en Copiloto y Cotización (§4.4 / AUDIT-A): hoy la columna se anima pero el contenido cambia en un frame.

Es la zona donde el vendedor pasa el día. Requiere pruebas con volumen real de resultados.

### Fase 5 — Consolidación de dialectos · riesgo medio
Migrar `globals.css` al vocabulario de tokens: colapsar 17 duraciones a 5-6, unificar los pares de keyframes duplicados, eliminar los dos `transition: all`. Es refactor amplio pero mecánico; hacerlo *después* de la Fase 1 para tener destino claro.

### Fase 6 — Performance · riesgo bajo
1. `.pc-bar`: `width` → `transform: scaleX()`.
2. `QuoteItems`: `height`/`padding` → `grid-template-rows` o transform.
3. Los 3 `box-shadow` animados → `opacity` de un `::after`.

Medible con perfilado antes/después.

### Fase 7 — View Transitions (opcional) · riesgo medio, impacto acotado
Solo el caso `cotizaciones → cotizacion/[id]` (§6). Un único shared element genuino. Evaluar si justifica la complejidad; puede quedar sin hacer.

**Lo que deliberadamente NO está en el plan:** rediseñar el motion system TS (ya es bueno), tocar Liquid Glass (bien acotado), agregar cobertura de reduced-motion (completa), animar scroll o agregar parallax (es una herramienta de trabajo), y animar el cambio de pestañas o los atajos de teclado (alta frecuencia → menos movimiento, no más).
