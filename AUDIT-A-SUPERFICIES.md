# AUDIT-A: Superficies, Overlays, Botones e Inputs

**Proyecto:** Cotizador (rápido)  
**Fecha:** Septiembre 2026  
**Auditor:** Antigravity (Teammate)  
**Modo:** Read-Only Audit  
**Objetivo:** Diagnóstico minucioso del *feel* de interacción, transiciones de superficies, overlays, estados de botones e inputs, con evidencia exacta de código (`archivo:línea`) y valores reales.

---

## 1. Inventario

| Componente | Archivo:Línea | Interacción | Qué hace hoy | Propiedad animada | Duración / Easing actual |
|---|---|---|---|---|---|
| **Cotizador Shell** | `src/components/shell/Cotizador.tsx:220-228, 284` | Cambio de estado de paneles (`rail`, `normal`, `wide`) | Conduce el grid CSS mediante springs reactivos | `gridTemplateColumns: columns` (inline CSS template) | Spring `stiffness: 380, damping: 32` (`motion.ts:18` spring `panel`) |
| **PaneResizer** | `src/components/shell/PaneResizer.tsx:58-70` | Drag manual de divisor de paneles | Mueve el handle con pointer events y actualiza variable Motion | `left: MotionValue<number>` | 0ms / Directo (1:1 tracking) |
| **CopilotPane** | `src/components/shell/CopilotPane.tsx:128-149` | Expansión / colapso del Copiloto | Cambia markup entre botón rail y panel completo condicionalmente (`!open` vs `open`) | Ninguna en contenido interno (solo grid outer) | 0ms en contenido interno (corte abrupto) |
| **CopilotPane (Overlay)** | `src/app/workspace.css:487` | Apertura en viewport angosto (`data-state="overlay"`) | Emerge desde la izquierda como drawer flotante | `animation: ws-copilot-in` (`transform: translateX`, `opacity`) | `220ms cubic-bezier(0.16, 1, 0.3, 1)` |
| **QuotePane** | `src/components/shell/QuotePane.tsx:67-95` | Expansión / colapso de cotización | Swapping condicional entre `<aside data-state="rail">` y `<aside data-state="normal">` | Ninguna en contenido interno | 0ms en contenido interno (corte abrupto) |
| **Workspace Tabs** | `src/components/shell/Workspace.tsx:158, 171` | Cambio de pestaña activa en Workspace | Desplaza la pastilla indicadora entre tabs | `layoutId="ws-tab-ind"` (`transform`, `width`) | Spring default de Motion (`layoutId`) |
| **Workspace Panels** | `src/components/shell/Workspace.tsx:82-88, 193-317` | Navegación entre vistas (Búsqueda, Descubrimiento, etc.) | Activa panel según atributo `data-dir` usando keyframes CSS | `animation: ws-panel-in-r / ws-panel-in-l` (`transform: translateX`, `opacity`) | `160ms cubic-bezier(0.16, 1, 0.3, 1)` |
| **Sheet (Bottom)** | `src/components/shell/Sheet.tsx:39, 90` | Transición entre detents (`closed`, `peek`, `half`, `full`) | Anima directamente la altura del contenedor | `style={{ height }}` con MotionValue | Spring `stiffness: 340, damping: 34` (`motion.ts:19` spring `sheet`) |
| **Sheet Scrim** | `src/components/shell/Sheet.tsx:82` / `workspace.css:2886` | Fondo oscuro del bottom sheet | Entrada con animación CSS; desmontaje instantáneo sin salida | `animation: sheet-scrim-in` (`opacity`) | `160ms ease-out` (entrada) / `0ms` (salida al desmontar) |
| **ShortcutsDialog** | `src/components/shell/ShortcutsDialog.tsx:25-35` / `workspace.css:3048, 3058` | Apertura / cierre de atajos de teclado (`?`) | Pop centrado en pantalla; desmontaje instantáneo al presionar Esc o clic fuera | `.kb-scrim`: `opacity` / `.kb-dialog`: `transform: translateY(-6px) scale(0.97)` | Scrim: `140ms ease-out` / Dialog: `180ms cubic-bezier(0.16, 1, 0.3, 1)` / Salida: `0ms` |
| **IntentEditor Popover** | `src/components/shell/IntentEditor.tsx:112` / `workspace.css:2860` | Apertura de editor de intenciones | Pop flotante anclado; desmontaje abrupto | `animation: pop` (`transform: translateY(-4px) scale(0.98)`, `opacity`) | `160ms cubic-bezier(0.16, 1, 0.3, 1)` / Salida: `0ms` |
| **TopBar Popovers** | `src/components/shell/TopBar.tsx:171, 387` / `workspace.css:2860` | Menús desplegables (Moneda, Info, Ajustes) | Aparecen con fade/pop; desaparecen en 0ms | `animation: pop` (`transform`, `opacity`) | `160ms cubic-bezier(0.16, 1, 0.3, 1)` / Salida: `0ms` |
| **MobileShell Swap** | `src/components/shell/MobileShell.tsx:75-110` | Cambio de vista móvil (Copilot vs Workspace) | Toggle mediante atributo HTML `hidden` | Ninguna | `0ms` (corte instantáneo sin continuidad) |
| **Mobile Quote Bar** | `src/components/shell/MobileShell.tsx:128` / `workspace.css:2990` | Barra inferior de resumen en móvil | Monta cuando hay items en cotización | `animation: mb-bar-in` (`transform: translateY(100%)`) | `200ms cubic-bezier(0.16, 1, 0.3, 1)` / Salida: `0ms` |
| **DateField Popover** | `src/components/DateField.tsx:118` / `globals.css:487` | Apertura de selector de fecha | Flotante debajo del input; desmontaje abrupto | `animation: dpIn` (`transform: translateY(-4px)`, `opacity`) | `160ms cubic-bezier(0.16, 1, 0.3, 1)` / Salida: `0ms` |
| **DateField Nav** | `src/components/DateField.tsx:142` / `globals.css:518` | Clic en flechas de mes anterior/siguiente | Botones de navegación de mes | `transform: none !important;` en `:active` | `0ms` (feedback anulado explícitamente) |
| **DateField Mes Grid**| `src/components/DateField.tsx:160` | Cambio de mes en calendario | Reemplaza matriz de días sin transición | Ninguna | `0ms` (salto visual abrupto) |
| **SearchForm Accordion** | `src/components/SearchForm.tsx:463` | Expandir opciones avanzadas | Monta condicionalmente bloque `.advanced` | Ninguna | `0ms` (salto vertical de layout) |
| **SearchForm Alert** | `src/components/SearchForm.tsx:498` | Advertencia de fechas faltantes (`missingDates`) | Monta bloque de error encima del botón de búsqueda | Ninguna | `0ms` (salto de contenido y empuje visual) |
| **TripBrief Missing** | `src/components/TripBrief.tsx:95` / `workspace.css:2349` | Validación de campo requerido sin completar | Aplica atributo `[data-missing]` | `border-color: var(--danger)`, `background: var(--danger-subtle)` | `0ms` (flash súbito de color rojo) |
| **Boton Estándar** | `src/app/workspace.css:752, 761, 2708` | Hover / Press en `.ws-btn` | Cambio leve de fondo; escala al presionar | `background-color`, `transform: scale(0.97)` | Hover: `120ms ease` / Active: `120ms cubic-bezier(0.16, 1, 0.3, 1)` |
| **Boton Primario** | `src/app/workspace.css:765, 773, 2712` | Hover / Press en `.ws-btn-primary` | Aclara fondo; escala al presionar | `background-color`, `transform: scale(0.97)` | Hover: `120ms ease` / Active: `120ms cubic-bezier(0.16, 1, 0.3, 1)` |
| **Boton Rail** | `src/app/workspace.css:522, 535` | Hover / Press en `.ws-rail-btn` | Hover cambia color de texto; no tiene `:active` definido | `color` sin transición explícita | `0ms` (snap inmediato en hover, feedback de click nulo) |
| **Boton Icono** | `src/app/workspace.css:372, 2708` | Hover / Press en `.ws-icon-btn` | Dos declaraciones contradictorias de transición y escala | `transform: scale(0.94)` vs `scale(0.97)` | `100ms ease-out` (línea 372) pisado por `120ms` (línea 2708) |
| **Inputs Shell** | `src/app/workspace.css:250, 260` | Focus en `.ws-field input` | Aplica anillo doble mediante box-shadow sin transición | `box-shadow: inset 0 0 0 1px ..., 0 0 0 3px ...` | `0ms` (destello instantáneo sin interpolación) |
| **Inputs Globales** | `src/app/globals.css:406, 412` | Focus en `input, select` estándar | Transiciona únicamente el borde; no hay halo | `border-color` | `150ms cubic-bezier(0.2, 0, 0, 1)` |

---

## 2. Hallazgos por Severidad

### P0: Experiencias Toacas, Cortes Abruptos o Falta Crítica de Feedback

#### 1. Desmontaje Asimétrico en Overlays, Modales y Scrims (0ms Exit Cut)
- **Evidencia:**  
  `src/components/shell/ShortcutsDialog.tsx:25`:
  ```tsx
  if (!open) return null;
  return (
    <div className="kb-scrim" onClick={onClose}>
      <div className="kb-dialog" onClick={e => e.stopPropagation()}>
  ```
  `src/components/shell/Sheet.tsx:82`:
  ```tsx
  {detent !== "closed" && (
    <div className="sheet-scrim" onClick={() => onDetentChange("closed")} />
  )}
  ```
  `src/components/shell/TopBar.tsx:171`:
  ```tsx
  {menuOpen && (
    <div className="ws-popover ws-menu-pop">...</div>
  )}
  ```
- **Por qué está mal:**  
  Todos los overlays y popovers cuentan con una animación de entrada vía CSS (`@keyframes pop`, `@keyframes sheet-scrim-in`, etc.), pero carecen de contenedor `<AnimatePresence>`. Al cerrar el modal o hacer clic en el backdrop, el componente se desmonta instantáneamente del árbol DOM de React.
- **Qué se siente:**  
  Una asimetría desconcertante: el modal "emerge suavemente con pop", pero al cerrarse "se apaga como una lamparita rota" en 0ms. Esto rompe de inmediato la ilusión de materialidad física y calidad artesanal.

---

#### 2. Layout Thrashing Severo al Redimensionar Paneles y el Sheet
- **Evidencia:**  
  `src/components/shell/Cotizador.tsx:220-228, 284`:
  ```tsx
  const copilotSpring = useSpring(copilotTarget, springConfig);
  const quoteSpring = useSpring(quoteTarget, springConfig);
  const columns = useMotionTemplate`${copilotSpring}px minmax(0, 1fr) ${quoteSpring}px`;
  // ...
  <motion.div className="ws-grid" style={{ gridTemplateColumns: columns }}>
  ```
  `src/components/shell/Sheet.tsx:39, 90`:
  ```tsx
  const height = useSpring(heights[detent], spring.sheet);
  // ...
  <motion.section className="sheet-panel" style={{ height }}>
  ```
- **Por qué está mal:**  
  Animar `gridTemplateColumns` y `height` en cada frame del ciclo del spring (60/120 FPS) fuerza al motor del navegador (Blink/Gecko) a recalcular el árbol de Layout y Reflow completo de todos los paneles internos (incluyendo tablas de vuelos, cotización y tarjetas complejas). No se está utilizando el motor de composición GPU (`transform`).
- **Qué se siente:**  
  Tirones perceptibles de framerate (micro-stutters) durante la apertura y colapso de los paneles laterales en pantallas densas, y pérdida de fluidez al arrastrar el Sheet táctil en dispositivos móviles.

---

#### 3. Cero Transición Interna al Pasar de `rail` a `normal` en Copilot y Cotización
- **Evidencia:**  
  `src/components/shell/CopilotPane.tsx:133-149`:
  ```tsx
  {!open ? (
    <button className="ws-rail-btn" ...>...</button>
  ) : (
    <>
      <header className="ws-pane-header">...</header>
      <div className="ws-pane-body">...</div>
    </>
  )}
  ```
  `src/components/shell/QuotePane.tsx:67-95`:
  ```tsx
  if (state === "rail") {
    return <aside className="ws-pane ws-quote" data-state="rail">...</aside>;
  }
  return <aside className="ws-pane ws-quote" data-state={state}>...</aside>;
  ```
- **Por qué está mal:**  
  Mientras la columna del grid se anima con el spring, el contenido interior cambia de golpe en un solo frame: desaparece el botón vertical del rail y aparece instantáneamente todo el contenido denso del panel sin ningún cross-fade, scale sutil ni retraso coordinado.
- **Qué se siente:**  
  El panel exterior se ensancha elásticamente, pero el contenido de adentro "parpadea en crudo" dentro de un contenedor en movimiento, generando colisión visual y sensación de desprolijidad.

---

#### 4. Destellos de Validación Abruptos (0ms Error Flash)
- **Evidencia:**  
  `src/app/workspace.css:2349`:
  ```css
  .tb-field[data-missing] input {
    border-color: var(--danger);
    background: var(--danger-subtle);
  }
  ```
  `src/components/SearchForm.tsx:498`:
  ```tsx
  {missingDates && (
    <div className="search-missing-dates-alert">
      <span>Indicá fechas para buscar</span>
    </div>
  )}
  ```
- **Por qué está mal:**  
  No existe transición alguna en el cambio de color de fondo ni en el borde; el campo pasa de neutral a rojo brillante en 0ms. Además, la alerta de fechas de búsqueda se monta sin transición de altura, empujando los controles inferiores hacia abajo en un salto repentino.
- **Qué se siente:**  
  Una bofetada visual agresiva. El usuario percibe un parpadeo duro en lugar de una advertencia elegante guiada por un pulso o un sacudón sutil (shake).

---

### P1: Oportunidades Clave para Elevar la Sensación Premium (Apple / Linear Feel)

#### 5. Hover Imperceptible y Desconectado en Botones Principales (`.ws-btn`)
- **Evidencia:**  
  `src/app/workspace.css:752, 761`:
  ```css
  .ws-btn {
    background: var(--paper-3); /* #ebe8e2 */
    color: var(--ink);
    border: 1px solid var(--border);
    transition: background-color 120ms ease, border-color 120ms ease;
  }
  .ws-btn:hover {
    background: var(--border-strong); /* #cdcac4 */
  }
  ```
- **Por qué está mal:**  
  El cambio de color entre `#ebe8e2` y `#cdcac4` es un desplazamiento apagado hacia un gris sucio. No hay ningún incremento en luminancia, no hay elevación sutil de sombra (`box-shadow`), ni transformación espacial mínima. Además, la variante `.ws-btn.quiet` no tiene regla hover propia y hereda este fondo oscuro.
- **Qué se siente:**  
  El botón parece "ensuciarse" o quedar desactivado en lugar de invitar a la acción. El usuario siente que el botón no reacciona vivamente a su puntero.

---

#### 6. Botones con Feedback de Presión (:active) Desactivado o Inexistente
- **Evidencia:**  
  `src/app/globals.css:518`:
  ```css
  button.dp-nav:active {
    transform: none !important;
  }
  ```
  `src/app/workspace.css:522, 535`:
  ```css
  .ws-rail-btn {
    /* No figura en la lista de selectores :active con scale(0.97) */
  }
  ```
- **Por qué está mal:**  
  `globals.css` suprime intencionalmente con `!important` el feedback de click en los botones de navegación del calendario. Y en el rail lateral (`.ws-rail-btn`), el botón vertical carece de cualquier estado `:active`.
- **Qué se siente:**  
  Sensación de botón "muerto" o no receptivo: el usuario hace clic para cambiar de mes o abrir el panel, y durante los milisegundos de presión no recibe confirmación táctil en pantalla.

---

#### 7. Falta de Continuidad Espacial (Spatial Anchoring) en Overlays y Popovers
- **Evidencia:**  
  `src/app/workspace.css:3058`:
  ```css
  .kb-dialog {
    /* Centrado absoluto */
    top: 50%; left: 50%;
    transform: translate(-50%, -50%);
    animation: pop 180ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes pop {
    from { opacity: 0; transform: translateY(-6px) scale(0.97); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  ```
- **Por qué está mal:**  
  Sin importar si el usuario abre el diálogo con `?` o desde el botón de ayuda en la esquina de la TopBar, el diálogo aparece invariablemente desde un punto abstracto en el centro de la pantalla con un desplazamiento vertical fijo (`-6px`). Lo mismo ocurre con el drawer de Copilot en overlay (`workspace.css:487`), que usa un `translateX(-16px)` arbitrario.
- **Qué se siente:**  
  Falta de cohesión física: los componentes no parecen habitar un espacio continuo de trabajo, sino que son capas desconectadas superpuestas sin relación de origen con el gatillo que las accionó.

---

#### 8. Acordeones y Secciones Colapsables Sin Transición de Altura
- **Evidencia:**  
  `src/components/SearchForm.tsx:463`:
  ```tsx
  {showAdvanced && (
    <div className="advanced">
      {/* Campos de aerolíneas, escalas, etc. */}
    </div>
  )}
  ```
- **Por qué está mal:**  
  Al activar "Opciones avanzadas", el contenido aparece instantáneamente, desplazando hacia abajo el botón principal de búsqueda y el resumen de viaje en 0ms.
- **Qué se siente:**  
  Un salto ortopédico en el formulario que descoloca la atención visual del operador.

---

### P2: Refinamientos y Pulido de Acabado

#### 9. Focus Ring Inmediato Sin Interpolación en Inputs
- **Evidencia:**  
  `src/app/workspace.css:250, 260`:
  ```css
  .ws-field input:focus {
    outline: none;
    box-shadow: inset 0 0 0 1px var(--border-strong), 0 0 0 3px var(--btn-ring);
  }
  ```
- **Por qué está mal:**  
  No hay declaración de `transition: box-shadow` en `.ws-field input`. Mientras que `globals.css:406` tiene `transition: border-color 150ms`, este campo del shell aplica una sombra de 3px de golpe.
- **Qué se siente:**  
  Un destello nítido que distrae innecesariamente al saltar de un campo a otro con la tecla `Tab`.

---

#### 10. Salto Visual al Cambiar de Mes en el DatePicker
- **Evidencia:**  
  `src/components/DateField.tsx:160`:
  ```tsx
  <div className="dp-grid">
    {days.map(...)}
  </div>
  ```
- **Por qué está mal:**  
  Al hacer clic en mes siguiente/anterior, la grilla completa de 35 o 42 días se re-renderiza en 0ms sin ninguna pista direccional (deslizamiento sutil horizontal o cross-fade rápido de números).
- **Qué se siente:**  
  Un cambio de números estático y duro, donde el ojo humano debe reorientarse para verificar si el mes avanzó o retrocedió.

---

#### 11. Reglas CSS Duplicadas y Contradictorias en Botones de Iconos
- **Evidencia:**  
  `src/app/workspace.css:372`:
  ```css
  .ws-icon-btn {
    transition: background-color 100ms ease, color 100ms ease, transform 100ms ease-out;
  }
  .ws-icon-btn:active {
    transform: scale(0.94);
  }
  ```
  vs `src/app/workspace.css:2708, 2712`:
  ```css
  .ws-btn, .ws-btn-primary, .ws-icon-btn {
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), ...;
  }
  .ws-btn:active, .ws-icon-btn:active {
    transform: scale(0.97);
  }
  ```
- **Por qué está mal:**  
  Hay una colisión directa de especificidad y orden en el archivo. La regla de la línea 2708 pisa a la de la línea 372, cambiando la escala de click de `0.94` a `0.97` y el tiempo de `100ms` a `120ms`.
- **Qué se siente:**  
  Inconsistencia en la mantenibilidad del código que puede revertirse según el orden de empaquetado o futuras ediciones.

---

### Lo que Ya Está Bien Resuelto (Reconocimiento de Buenas Prácticas)

1. **Indicador de Pestañas Activas con `layoutId`:**  
   En `src/components/shell/Workspace.tsx:158, 171`, el uso de `<motion.span layoutId="ws-tab-ind" />` produce un deslizamiento elástico y suave de la pastilla entre pestañas ("Vuelos", "Descubrimiento", "Hoteles", etc.), otorgando excelente feedback espacial.
2. **Tokens de Springs Físicos Centralizados en `motion.ts`:**  
   `src/lib/ui/motion.ts` tiene definidas constantes físicas de alta calidad (`snappy`, `default`, `panel`, `sheet`, `fly`) que evitan el rebote caricaturesco y priorizan la inercia controlada recomendada por guías como Apple Human Interface Guidelines y Linear.
3. **Efecto Vuelo a Cotización (`flyToQuote`):**  
   El feedback al agregar un resultado a la cotización conecta visualmente el origen con el destino de manera impecable.

---

## 3. Inconsistencias Detectadas

### A. Dispersión Caótica de Duraciones Hardcodeadas en CSS
En lugar de basarse en una escala acotada de tokens (ej: `fast: 120ms`, `normal: 180ms`, `slow: 240ms`), conviven valores arbitrarios dispersos:
- **100ms:** `workspace.css:372` (`.ws-icon-btn`)
- **120ms:** `workspace.css:752` (`.ws-btn:hover`), `workspace.css:2708` (`:active` global)
- **140ms:** `workspace.css:3048` (`.kb-scrim`)
- **150ms:** `globals.css:406` (`input, select`)
- **160ms:** `workspace.css:88` (`ws-panel-in`), `workspace.css:2860` (`.ws-popover`), `workspace.css:2886` (`.sheet-scrim`), `globals.css:487` (`.dp-pop`)
- **180ms:** `workspace.css:126` (`.ws-segmented button`), `workspace.css:3058` (`.kb-dialog`)
- **200ms:** `workspace.css:2990` (`.mb-quotebar`)
- **220ms:** `workspace.css:487` (`.ws-copilot[data-state="overlay"]`)
- **240ms:** `workspace.css:2820` (`.ws-workspace-body section`)
- **260ms:** `workspace.css:1420` (`.ws-proposal`)

### B. Dispersión de Funciones de Easing
Se detectan múltiples curvas cúbicas incompatibles compitiendo entre sí:
1. `cubic-bezier(0.16, 1, 0.3, 1)`: Easing predominante (equivalente al token `EASE_OUT` en `motion.ts`), pero reescrito inline decenas de veces.
2. `cubic-bezier(0.2, 0, 0, 1)`: Utilizado únicamente en `globals.css:406` para inputs genéricos.
3. `cubic-bezier(0.32, 0.72, 0, 1)`: Utilizado en `motion.ts:57` para `fade.in`.
4. Curvas genéricas de navegador: `ease`, `ease-out`, `ease-in-out` repartidas sin criterio uniforme en botones y tooltips.

### C. Desconexión entre Tokens de TypeScript (`motion.ts`) y CSS
`src/lib/ui/motion.ts` contiene una base excelente de constantes (`EASE_OUT`, `spring.panel`, `fade.in = 160ms`, `fade.out = 111ms`), pero **ninguna de estas constantes está expuesta como variable CSS** (por ejemplo, `--ease-out`, `--duration-fast`, `--duration-normal`). Como consecuencia, todo el código CSS de `workspace.css` y `globals.css` duplica números mágicos manualmente.

---

## 4. Qué NO Hay que Animar Acá y Por Qué

Para preservar la agilidad de un sistema de trabajo profesional (donde el vendedor cotiza viajes repetidamente durante 8 horas al día), es crítico mantener una disciplina estricta de no-animación en las siguientes áreas:

1. **El Arrastre Continuo de Paneles (`PaneResizer`):**  
   *Por qué:* Cuando el usuario toma el divisor entre paneles y lo mueve con el cursor o el dedo, la actualización debe ser 1:1, sincrónica y sin resorte (`damping`/`stiffness`). Introducir inercia o retraso artificial al arrastrar genera sensación de pesadez y lag en el ratón.
2. **Cifras y Dígitos Numéricos en Cotización y Totales:**  
   *Por qué:* Los precios (ej. `$1,420 USD` vs `$1,450 USD`) no deben animarse con ruletas de números continuas durante la edición rápida. Las variaciones de ancho de fuente tabular provocan sacudidas horizontales (jitter) que dificultan la lectura ejecutiva de los totales.
3. **Escritura y Filtrado en Tiempo Real (Typing en Inputs):**  
   *Por qué:* No debe existir ninguna animación en el cursor de texto, labels flotantes o en la aparición de caracteres mientras el operador tipea nombres de destinos o fechas. El input debe responder de forma inmediata (<16ms) a cada pulsación de tecla para evitar sensación de latencia.
4. **Desmontaje / Filtrado Masivo de Filas de Tablas:**  
   *Por qué:* Si el vendedor aplica un filtro rápido (ej. "Solo vuelos directos"), animar la salida con staggered fade de 50 o 100 tarjetas saturaría la GPU y demoraría la toma de decisiones. El refresco de datos en grillas de alta densidad debe ser instantáneo o resolverse con un cross-fade atómico global de 100ms.
5. **Animación de Propiedades de Layout (`width`, `height`, `margin`, `padding`, `top`, `left`):**  
   *Por qué:* Disparan cálculos síncronos de Layout y Paint en el hilo principal de la CPU. Todo movimiento de apertura/cierre de paneles flotantes y modales debe basarse estrictamente en `transform: translate3d()` y `opacity`.

---

## Resumen Ejecutivo para el Lead

- **Recuento de Hallazgos por Severidad:**
  - **P0:** 4 hallazgos críticos (Desmontaje instantáneo 0ms en todos los modales/popovers; Layout thrashing en `gridTemplateColumns` y `height`; Transición nula de contenido interno en paneles rail; Destello súbito de error en validaciones).
  - **P1:** 4 hallazgos de alto impacto (Hover apagado y sucio en `.ws-btn`; Feedback `:active` suprimido en botones de calendario y rail; Falta de anclaje espacial en diálogos; Acordeones sin transición suave).
  - **P2:** 3 hallazgos de refinamiento (Focus ring sin interpolación; Salto de mes en selector de fecha; Reglas CSS duplicadas y en conflicto).

- **Las 3 Cosas que Más Rompen la Sensación Premium:**
  1. **El corte seco de 0ms al cerrar cualquier modal, popover o scrim:** Entran con suavidad y desaparecen como un parpadeo roto sin animación de salida.
  2. **El redimensionamiento por propiedades de Layout (`gridTemplateColumns` y `height`):** Provoca micro-tirones y reflow completo en lugar de compositarse limpiamente en GPU.
  3. **El hover opaco y la falta de feedback táctil de presión:** Botones que se oscurecen como si estuvieran inhabilitados y botones sin respuesta física al clic (`transform: none !important` en calendario y rail sin `:active`).
