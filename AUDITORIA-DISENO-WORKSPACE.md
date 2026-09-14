# Auditoría de diseño: el workspace del Cotizador Travel One

> **Fecha:** 2026-09-13 · **Base:** `docs/prototipo-rediseno.html` (commit `47001cc`) + código real (`src/app/page.tsx`, `src/lib/quote/session.ts`, `globals.css`) + auditorías previas (`AUDITORIA-UX-ARQUITECTURA.md`, sección M).
> **Referencias:** skill `emilkowalski/skills › apple-design` (leída, no instalada) y skill `liquid-glass` de rshankras (leída; está pensada para SwiftUI `.glassEffect()`, así que acá se traducen sus principios a web).
> **Estado (2026-09-14):** **implementada** en 12 fases (F0–F11), una por commit. Ver "Estado de la implementación" abajo; el resto del documento es la auditoría original y queda como referencia de las decisiones.

---

## Estado de la implementación (2026-09-14)

| Fase | Commit | Qué quedó |
|---|---|---|
| F0 | `3eb9f17` | `motion` 13.2 y helper de plataforma (atajos Ctrl/⌘). |
| F1 | `8974f2a` | **QuoteSession v2**: opciones A/B/C → ítems tipados con neto, markup por ítem, por persona, redondeo; migración de v1 al leer. Se corrigieron los 4 errores de datos del prototipo (neto que cierra, fechas vuelo/hotel, ida y vuelta, por persona vs total). |
| F2 | `9d2c220` | Workspace de 3 zonas real (`components/shell`), `useSearchController` con cancelación, presets en px con invariantes (`lib/ui/layout.ts`), atajos, rutas `/cotizaciones` y `/cotizacion/[id]`. |
| F3 | `508170d` | Restricciones del cliente como estado (días excluidos, parser rioplatense), pedido editable como tokens en la barra, grillas rayadas. |
| F4 | `c018504` | Calor por cuantiles con mínimo marcado, marginales y cruz; un solo verbo "Agregar" con deshacer (sin barra flotante: un clic menos); destinos como tabla; modo cliente. |
| F5 | `9817950` | Quote builder: estados riel/compacto/normal/editor, opciones con total, editor con margen por ítem, traslados/asistencia/extras, pax por tipo, re-cotizar, vista previa sin datos del vendedor y **autoguardado** (sin botón Guardar). |
| F6 | `6f43987` | Limpieza visual: 214 → 8 estilos inline (solo dinámicos), sin mayúsculas espaciadas, precios en sans tabular, `--text-3` a AA, un solo azul por zona, íconos 1.5. |
| F7 | `54dcbb5` | Movimiento: columnas con resortes interrumpibles, separadores arrastrables con snap por momentum, indicador de pestaña compartido, fantasma de "Agregar", cifras con fundido, orden estable bajo el cursor, reduce-motion. |
| F8 | `b58502d` | Liquid Glass solo con contenido detrás: barra de pestañas al scrollear (L3), popovers/menú/copiloto flotante (L4); sólido con transparencia reducida; filos con más contraste. |
| F9 | `cde29bc` | Responsive: teléfono con una superficie a la vez + mini-barra de cotización en hoja con detents; tablet con copiloto en hoja. |
| F10 | `7e0292c` | **La IA en un solo hilo por cotización**: una caja que interpreta, ajusta y analiza; lo que gasta queda como propuesta (Aplicar/Descartar) y se anota en el workspace. |
| F11 | (este) | Pulido: esqueletos con forma real, estados vacíos con acción, motivos en deshabilitados, ayuda de grilla plegable, mapa de atajos (`?`), microcopy. |

**Desvíos deliberados respecto del plan**
- Sin barra flotante de selección (F4): "Agregar" directo + deshacer es un clic menos.
- El hilo del copiloto se agregó como campo opcional de v2 (`session.thread`) en vez de subir a v3: es aditivo y las sesiones viejas siguen siendo válidas.
- Las columnas no se animan con CSS: Chrome no interpola `grid-template-columns` con `1fr`; se usan resortes de `motion`.
- El prompt de `explain-research` no se tocó (citar columnas queda pendiente, es del lado server).

**Pendiente / no verificado**
- La tabla de Destinos y la actividad del research en el hilo no se probaron contra el bot real (consume Apify/Ignav pagos); están cubiertas por tests.
- Export a PDF: sigue fuera de alcance.
- En el equipo de la usuaria, Windows tiene **reducir movimiento** y **transparencia** desactivados: la app respeta eso (sin animaciones, superficies sólidas). Para ver motion y vidrio, activarlos en Configuración de Windows.

---

## 0. Antes de empezar: qué se auditó de verdad

Hay dos productos distintos y conviene no confundirlos:

| | Producción (`src/app/page.tsx`) | Prototipo (`docs/prototipo-rediseno.html`) |
|---|---|---|
| Layout | Una sola ruta con ~14 paneles apilados; el total queda en `y=2051` | Tres zonas: Copiloto · Workspace · Cotización |
| Motion | Casi nada (13 `transition` en todo `globals.css`) | Hovers de 150 ms y `grid-template-columns` en 250 ms; cerrar el copiloto usa `display:none`, así que en la práctica **no anima** |
| Modelo de cotización | `QuoteSession` con **1 vuelo + 1 hotel + package** | Muestra traslados y redondeo, **que no existen en el modelo** |
| Responsive | 5 breakpoints para una página apilada | Un solo breakpoint (900px) que apila todo |
| Dependencias de motion | Ninguna (`next`, `react`, `zod`) | Solo CSS |

**Esta auditoría evalúa el prototipo**, porque es la arquitectura elegida, y marca cada vez que el prototipo promete algo que el código todavía no puede sostener.

### Errores de datos del prototipo (hay que corregirlos primero: le quitan credibilidad a todo lo demás)

1. **El neto no cierra.** Los ítems muestran vuelo US$ 1.240 + hotel US$ 970 = US$ 2.210, que es el *total al cliente*. Pero debajo aparece "Neto US$ 1.768". El vendedor no puede saber si los precios de los ítems son costo o venta, y en una herramienta de márgenes eso es grave.
2. **Las fechas del hotel no coinciden con el vuelo.** El vuelo es 20 sep → 27 sep, pero el hotel dice "27 sep · 7 noches", o sea que el check-in cae el día de la vuelta.
3. **Un ida y vuelta con una sola franja horaria.** En Vuelos, "08:15 → 17:55" es una sola pierna. Falta la vuelta.
4. **No queda claro si el precio es por persona o total.** Con "2 adultos" arriba, "US$ 1.240" puede ser cualquiera de las dos cosas. Es el error más caro que puede cometer un cotizador.

---

## 1. Diagnóstico en una frase

> La arquitectura de tres zonas es correcta. La ejecución imita a macOS en la superficie (semáforos falsos, blur sin nada detrás, dock decorativo, tres ventanas con el mismo peso) y todavía no resuelve lo que hace productivo a un workspace: **jerarquía de foco, un solo verbo para "agregar a la cotización", restricciones que se vuelven estado y un quote builder que escale más allá de 1 vuelo + 1 hotel.**

---

## 2. Top bar

### Qué hay hoy (dos barras = 90px de chrome)
- **Barra 1 (50px):** TRAVEL ONE · Guardado 14:32 · [Copiloto] · `⌘ K` · ⚙ · ☾
- **Barra 2 (40px):** EZE → GIG, SSA, GRU · desde 20 sep, ventana 30 d · 7–10 noches · 2 adultos · POS US · [Editar búsqueda]
- Encima, una barra de ventana falsa con semáforos rojo/amarillo/verde.

### Problemas
| Elemento | Veredicto | Motivo |
|---|---|---|
| Semáforos macOS | **Eliminar** | Es una web app que la usuaria usa en **Windows**. Es imitación decorativa, no un principio. |
| Dos barras apiladas | **Fusionar** | 90px de chrome para una herramienta densa. El resumen de búsqueda es lo más útil de todo el chrome y hoy está en la barra secundaria. |
| `⌘ K` como etiqueta estática | **Convertir** | No es un botón, no hace nada, y en Windows el atajo es `Ctrl K`. Tiene que detectar la plataforma. |
| Toggle de tema | **Mover a menú** | Se usa una vez por semana y está en el lugar más valioso de la pantalla. |
| ⚙ Configuración | **Mover a menú** | Lo mismo. |
| "Guardado 14:32" con punto verde | **Bajar el tono** | El estado normal no merece color. El color se reserva para "sin guardar" o "error al guardar". |
| Botón de texto "Copiloto" | **Reemplazar** | Pasa a ser parte del control de layout (ver §7). |
| "POS US" | **Ocultar si es el default** | Es un dato técnico. Mostrarlo solo cuando no es el valor por defecto. |
| "Editar búsqueda" | **Eliminar el botón** | El resumen mismo es editable: cada token abre un popover que edita **ese** campo. |
| Nombre de la cotización ("Pérez · Brasil octubre") | **Promover** | Hoy vive en la barra falsa de ventana. Es la identidad del trabajo y abre el selector de cotizaciones. |

### Propuesta: una sola barra de 52px

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ◆ Pérez · Brasil oct ▾   │ EZE → GIG·SSA·GRU  20 sep ±30d  7–10 n  2 ad  ⊘ domingo │  ● Buscando 3/8   ▢▣▢  ⋯ │
│   guardado               │ └ tokens editables in situ ┘      └ restricción ┘       │  └ solo si corre ┘ layout menú│
└──────────────────────────────────────────────────────────────────────────────────┘
```

- **Izquierda:** marca mínima + nombre de la cotización (abre un popover con las cotizaciones recientes; `Ctrl O`). Así se resuelve la duda pendiente del *sidebar*: **no hace falta un sidebar permanente**. La lista de cotizaciones es otra tarea y puede vivir en su propia ruta (`/cotizaciones`); dentro de una cotización rige la regla de continuidad.
- **Centro:** el pedido como **tokens editables** y las **restricciones** como chips (se explica en §4).
- **Derecha:** estado del agente (solo mientras trabaja), selector de layout (3 íconos) y menú `⋯` con tema, configuración, atajos y exportar.

---

## 3. Composición general

Medido a 1440px: `340px | 1fr | 316px` con 10px de separación queda **copiloto 24% · workspace ~52% (≈744px) · cotización 22%**.

| Pregunta | Respuesta |
|---|---|
| ¿El copiloto ocupa demasiado? | **Sí, en fase de investigación.** 340px fijos, más un dock flotante, más un input de 48px, para un hilo que casi siempre tiene 3 o 4 mensajes. |
| ¿El workspace ocupa demasiado? | **No, ocupa poco.** Es la zona más importante y tiene la menor proporción de píxeles útiles. El heatmap entra en 5 columnas. |
| ¿La cotización ocupa demasiado? | **Ocupa lo justo en ancho**, pero tiene la parte inferior vacía y un bloque negro que es el elemento de mayor contraste de toda la pantalla. |
| ¿Las tres zonas compiten? | **Sí, es el problema principal de composición.** Son tres paneles blancos con el mismo radio (18px), la misma sombra (`--sh-2`) y el mismo filo. No hay foco. El ojo salta entre la caja negra del total y las celdas negras del heatmap, que usan el mismo token. |
| ¿Hay suficiente aire? | Adentro sí. **Afuera sobra**: 10px de canal más 18px de radio más sombras suman un marco perceptual de ~30px alrededor de cada zona, que es espacio que no trabaja. |
| ¿Hay demasiada información a la vez? | No en cantidad. El problema es que **todo tiene el mismo volumen**. |

### Cómo corregirlo sin romper las "tres ventanas" que ya se validaron
- **El workspace es la hoja principal:** la superficie más luminosa (en claro, blanco cálido; en oscuro, el gris más alto) con la sombra más suave.
- **Copiloto y Cotización se retiran un tono:** superficie `surface-2` con sombra casi nula. Siguen siendo ventanas, pero dejan de competir.
- **El total no es una losa negra mientras se explora.** Es un número grande con tipografía tabular sobre la superficie. El relleno sólido aparece recién cuando la cotización está completa o en modo Armar. El énfasis responde al momento del trabajo.
- **Canal de 8px y radio de 14px** para las zonas. El radio de 18px queda para superficies flotantes.

---

## 4. Columna 1: Copiloto

### ¿Debe ser una columna permanente?
**No como columna de ancho fijo. Sí como presencia permanente.** El copiloto tiene que estar siempre *disponible y visible en su estado*, pero no siempre *abierto*. Estados:

| Estado | Ancho | Qué muestra |
|---|---|---|
| **Riel mínimo** | 56px | Avatar/estado del agente (inactivo / pensando / trabajando / terminó), badge con propuestas pendientes y botón para abrir. Si el agente está trabajando, un anillo de progreso. |
| **Normal** | 320px | Hilo + pedido fijado + input |
| **Amplio** | 440px (máx. 480) | Para conversar o leer un informe de research largo |
| **Overlay** | 360px flotante | Solo por debajo de 1100px de ancho, o invocado con `Ctrl K` desde el riel mínimo |

**Fullscreen para el copiloto: no.** Lo convierte en un chatbot y lo separa de la evidencia, que fue justamente lo que se rechazó en la auditoría del 2026-09-09. Un texto más ancho que ~65 caracteres por línea además se lee peor. **Proponer 55% de ancho para el copiloto es un error**: a 1440px son 790px de columna de texto.

**Cuándo se abre solo:** únicamente por intención explícita (escribir en `Ctrl K`, tocar "Explicar", tocar el badge de propuestas). **Cuándo se minimiza solo:** nunca por su cuenta. Como mucho lo *sugiere* (por ejemplo, al entrar en modo Armar el preset lo pasa a riel mínimo, pero eso lo dispara la acción del usuario).

### El problema central: hoy la columna mezcla cuatro cosas
El hilo del prototipo intercala prosa, un rastro de actividad ("Exploró 40 combinaciones · 6,2 s"), una tarjeta de propuesta con tres botones y una oferta ("Si querés, comparo…"). Esa mezcla **está mal**, porque cada tipo de contenido tiene otro ciclo de vida:

| Tipo | Qué es | Dónde vive | Persistencia |
|---|---|---|---|
| **Conversación** | Lo que dijo el vendedor y lo que razonó la IA, en prosa corta | Hilo del copiloto | Persistente por cotización |
| **Actividad** | El agente trabajando: progreso, qué está probando | **Una línea** en la cabecera del copiloto + estado en la top bar. El detalle se despliega a pedido. **Nunca en el hilo.** | Efímera; al terminar se reduce a un resumen de una línea en el hilo ("Comparó 3 destinos · 8 búsquedas") |
| **Resultados** | Datos estructurados: celdas, filas, precios | **Workspace. Siempre.** El chat nunca renderiza tablas ni tarjetas de datos; las *referencia* ("Ver en la grilla" resalta la celda) | Persistente en el workspace |
| **Acciones / propuestas** | `QuoteAction[]` con delta de precio: aplicar, descartar | **Dos lugares a la vez:** inline en el workspace, sobre la evidencia (un anillo en la celda con el delta), y una bandeja de "Propuestas pendientes" en el copiloto | Hasta que se aplican o descartan; después pasan a ser una línea del historial de decisiones |
| **Eventos de sistema** | Búsqueda terminada, precio cambió, guardado, tarifa vencida | Separadores discretos con hora en el hilo + estado en la top bar. **Sin toasts**, salvo el de deshacer. | Historial |

### Lo que falta y es lo más valioso: el pedido fijado
Hoy "el cliente no puede salir un domingo" es un mensaje que se pierde en el scroll. **Una restricción dicha en conversación tiene que convertirse en estado:**

1. El vendedor escribe *"no puede salir un domingo"*.
2. La IA responde con una línea y **crea una restricción**: aparece el chip `⊘ domingo` en la top bar (lo podés quitar con ×) y en la grilla las filas de domingo quedan **rayadas, no borradas**, para que se sepa que existen.
3. La cabecera del copiloto muestra **"Pedido del cliente"**, plegable: pasajeros, presupuesto, restricciones y preferencias.

Esto es lo que distingue un cerebro de un chatbot: *la conversación produce estado visible y reversible.*

### Qué agregar, eliminar y mover

| | Copiloto |
|---|---|
| **Agregar** | Pedido del cliente fijado; bandeja de propuestas pendientes con contador; historial de decisiones (aplicó/descartó, con precio); detener y cancelar el agente (hoy no hay `AbortController` en una operación paga de ~50 s) |
| **Eliminar** | **El dock flotante** (repite las tabs, tapa el hilo, la manija de arrastre no arrastra y su "+" no dice qué agrega); el botón "←" de propuesta anterior (ambiguo); el pin (sin sentido si hay estados de layout); los segundos ("6,2 s") del rastro; la píldora "Viendo · …" como burbuja (pasa a ser subtítulo de la cabecera) |
| **Mover** | La actividad del hilo a la cabecera; los resultados al workspace; la oferta "¿comparo 3 destinos?" a una **sugerencia accionable** con costo estimado ("3 destinos · ~8 búsquedas · ~50 s") |
| **Convertir en interacción** | "Ver en la grilla" pasa a ser hover sobre la propuesta, que resalta la celda en vivo sin clic |
| **Drawer** | El log completo del agente ("Ver qué probó") |
| **Modal** | Nada |
| **Retraer** | Todo el copiloto a riel mínimo en modo Investigar y Armar |
| **Persistente** | Hilo, pedido fijado e historial de decisiones |
| **Oculto hasta que haga falta** | Log del agente, costo en llamadas, modelo usado |

---

## 5. Columna 2: Workspace

### ¿Son correctos los modos Explorar / Comparar destinos / Vuelos?
**Las tabs como modos del mismo workspace sí están bien. Los modos elegidos, no.** Mezclan tres niveles de abstracción:
- *Explorar* es una tarea (buscar fechas).
- *Comparar destinos* es otra tarea.
- *Vuelos* es un tipo de objeto.
- **Y falta Hoteles**, aunque el hotel está en la cotización y el modelo ya lo tiene (`SELECT_HOTEL`, `HotelResults.tsx`).

### Propuesta: las tabs son el embudo de decisión

```
  Destinos        Fechas            Vuelos            Hoteles
  GIG ✓           20 sep · 7 n ✓    LATAM 08:15 ✓     —
```

- El orden sigue cómo decide el vendedor: **dónde → cuándo → qué vuelo → qué hotel**.
- Cada tab muestra **debajo la elección actual**. Es un segmented control que al mismo tiempo funciona como resumen del estado.
- Con un solo destino, "Destinos" se oculta. Coincide con el ruteo que ya existe (1 destino → grilla, 2 o más → bot/research).
- Elegir algo en una tab **arrastra el contexto** a la siguiente con una transición de elemento compartido: la fila GIG de Destinos *se convierte* en el encabezado de la grilla de Fechas. Así se siente "el mismo espacio", sin navegar entre páginas.
- Nunca se bloquea el salto: podés ir a Vuelos sin haber pasado por Fechas.

### Destinos (hoy "Comparar destinos")
**La tabla es la representación correcta:** comparar es alinear columnas. Las tarjetas estarían mal. Lo que hay que corregir:

| Hoy | Propuesta |
|---|---|
| `★ oportunidad` en la fila ganadora | La palabra es vaga. **Marcar la celda ganadora en cada columna** (total más bajo, duración más corta, hotel mejor puntuado) en negrita, con un micro-rótulo solo en el encabezado de la columna: *más barato · más rápido · mejor hotel*. Cada destino gana en lo que gana. |
| Totales absolutos | Agregar **delta contra el mejor** (`+170`, `+430`) en `text-2`. Que el vendedor no tenga que restar. |
| "Hotel 970" sin nombre | Un precio de hotel sin hotel no se compara. Mostrar nombre, estrellas y puntuación (LiteAPI trae reviews). |
| "Duración 9h 40" | Aclarar que es la ida. Poner ida/vuelta o "máx." |
| Botón primario "Cotizar" en cada fila | Clic en la fila = seleccionar. La acción **"Usar"** aparece al pasar el mouse o sobre la fila seleccionada. |
| Opciones alternativas como tarjetas dentro de la tabla | **Filas anidadas con las mismas columnas.** Las tarjetas dentro de una tabla rompen la alineación, que es justamente lo que la tabla aporta. |
| Dot plot debajo | **Eliminar con 5 destinos o menos**: repite la tabla. Recién suma con 6 o más destinos. |
| La IA explica en el chat | **Una línea arriba de la tabla**, citando columnas: *"GIG: el más barato y directo. GRU es 45 min más rápido pero +US$ 430."* El detalle por fila aparece al desplegarla. |

### Fechas (hoy "Explorar")
La grilla salida × duración es **la pieza más fuerte del producto** y la sección M.1 ya corrigió la rampa. Lo que suma:
- **Mínimos marginales:** el mejor precio por fila (fecha) y por columna (noches), en una fila y una columna extra. Responde "¿qué fecha conviene?" sin recorrer 150 celdas.
- **Hover en cruz** (fila + columna resaltadas) en lugar del `translateY(-1px)` con sombra que tiene hoy cada celda. Con 150 celdas que se levantan, hay ruido.
- **Estimado vs. confirmado como estado visual principal.** El calendario nativo de ITA da precios **estimados** (entre 3% y 24% arriba, según la memoria del proyecto). Propuesta: estimado = `~1.240` en `text-2` con fondo de la rampa al 60%; confirmado = valor pleno. El filo verde inferior de "verificado" sobre celdas negras agrega ruido; conviene reemplazarlo.
- **Oportunidades como anotaciones sobre la grilla** (hasta 3, con anillo y un rótulo corto), no como una lista aparte.
- **La IA llena el workspace mientras trabaja:** las celdas llegan por streaming (ya existe desde F0) y pasan de trama rayada a valor.
- Restricciones activas = filas rayadas (§4).

### Vuelos

| Visible (sirve para decidir) | Expandible (sirve para profundizar) | Contextual (hover o popover) |
|---|---|---|
| Horarios de **ida y vuelta** | Segmentos, escalas con tiempo de conexión, aeropuerto de conexión | Por qué tiene este puesto en el ranking (desglose de pesos) |
| Aerolínea | Equipaje exacto (piezas y kg) | Proveedor y antigüedad del precio ("Ignav · hace 12 min") |
| Escalas (número + dónde) | Condiciones de la tarifa: cambios, reembolso | Mismo itinerario en otros proveedores |
| Duración total | Avión, clase o marca tarifaria | Historial o tendencia del precio |
| **Precio por persona y total** (uno principal, el otro en `text-2`) | Self-transfer, pernocte | |
| Ícono de equipaje incluido | | |
| Reservable / referencia (solo si es referencia) | | |

Además:
- Los chips de filtro **no pueden ser negros** (`--accent`). El negro es para datos; los chips son controles. Usar `surface-2` con filo.
- La píldora "mejor valor" en la fila repite el modo de orden elegido. **Eliminarla.**
- El resumen de pesos plegado ("Precio 45 · Duración 20…") está muy bien resuelto. Hay que conservarlo.
- Detalle de un vuelo: **se despliega en la misma fila**, sin tomar la columna de Cotización. El total tiene que seguir visible.

### Hoteles (nueva tab)
Lista con foto chica (es el único lugar donde la imagen ayuda a vender), nombre, estrellas, puntuación, distancia a un punto de referencia, régimen, cancelación y precio total de la estadía. La fecha de check-in se toma **del vuelo elegido** (el reducer ya reconcilia fechas en `buildPackage`; la UI tiene que mostrarlo).

### Barra flotante de selección (nueva)
Al seleccionar una fila en cualquier modo, aparece abajo del workspace una barra flotante de vidrio:
`LATAM · 08:15 · US$ 1.240   [Agregar a Opción A]  [Comparar]  Esc`
Es **el único lugar** donde se agrega a la cotización desde el workspace. Hoy hay cuatro verbos distintos para la misma acción: *Cotizar* (Destinos), *Elegir* (Vuelos), *Aplicar* (Copiloto) y *+* (dock). **Tienen que quedar uno solo: "Agregar".** (*Aplicar* se conserva únicamente para las propuestas de la IA, porque aplica un diff y no agrega un ítem.)

---

## 6. Columna 3: Cotización (quote builder)

### El problema estructural
El modelo actual (`QuoteSession.selection = { flight, hotel, package }`) **no puede ser un quote builder**. Es un resumen de dos selecciones. Mientras no cambie el modelo, cualquier rediseño de esta columna es maquillaje. **Es el P0 más importante del roadmap.**

### Modelo que la UI necesita (conceptual)
```ts
Quote {
  client, pax: { adults, children, infants }, currency, validUntil
  options: Option[]            // A / B / C: los clientes suelen recibir 2 o 3
}
Option {
  label, items: Item[], markup: { mode: "global" | "per-item", percent }, rounding
}
Item {
  kind: "flight" | "hotel" | "transfer" | "insurance" | "extra"
  net, markupPercent?, sell, perPax: boolean
  source, pricedAt, status: "confirmed" | "estimated" | "stale"
}
```
Acciones nuevas en el reducer: `ADD_ITEM`, `REMOVE_ITEM`, `SET_ACTIVE_OPTION`, `DUPLICATE_OPTION`, `SET_ITEM_MARKUP`, `REPRICE_ITEM`, `ADD_CONSTRAINT`. **Son las mismas que va a proponer la IA** (contrato `QuoteAction[]`, que ya está decidido).

### Estados de la columna

| Estado | Ancho | Contenido |
|---|---|---|
| **Riel mínimo** | 64px | Total vertical compacto, cantidad de ítems y punto de alerta si hay un precio vencido |
| **Compacto** | 280px | Ítems en una línea (tipo + precio de venta) y total |
| **Normal** | 320–340px | Ítems con meta, neto, margen y total; opción activa |
| **Editor** | 560–640px | Tabla de líneas: ítem · neto · markup · venta · por persona. Opciones A/B/C como columnas comparables. |
| **Vista previa** | El workspace completo se convierte en el **documento para el cliente**; la columna queda como panel de edición al costado |

**Sticky:** siempre. **Retráctil:** sí, hasta el riel mínimo, que *nunca* oculta el total. **Fullscreen:** no para la columna; la *vista previa* ocupa el workspace. La idea de "Quote focus al 55–65%" se resuelve mejor así: **lo que se agranda es el documento, no la columna.**

### Qué muestra siempre / qué oculta
- **Siempre:** opción activa, ítems con precio de venta, total al cliente, pasajeros y moneda, y un aviso si hay precios estimados o vencidos.
- **Normal (visible para el vendedor):** neto, margen en % y en $, redondeo.
- **Desplegable:** neto por ítem, fuente, hora del precio, condiciones.
- **Modo cliente** (un toggle, `Ctrl Shift M`): **oculta neto, margen y fuentes**. Un vendedor muchas veces comparte pantalla con el cliente o lo tiene sentado enfrente. Hoy no existe y es imprescindible.

### Cómo escala
- **Varios vuelos** (multidestino, tramos): ítems agrupados por tramo.
- **Varios hoteles:** uno por ciudad, ordenados por fecha. Se ven como un itinerario, no como una lista.
- **Varias propuestas:** tabs A/B/C arriba de la columna. La opción activa es el **destino** de "Agregar" y se indica en la barra flotante del workspace.
- **Traslados, seguros y extras:** slots vacíos *sugeridos* según el itinerario ("Traslado GIG → hotel"), nunca slots fijos siempre visibles.
- **Márgenes distintos:** markup global con override por ítem; el override se marca con un punto.
- **Pasajeros distintos:** precio por tipo de pasajero en el editor; el total sigue siendo uno.
- **Validez:** "Precios verificados hace 2 h · Re-cotizar". Antes de enviar al cliente, el sistema re-verifica.

### Qué agregar, eliminar y mover
| | Cotización |
|---|---|
| **Agregar** | Opciones A/B/C, modo cliente, validez y re-cotización, deshacer (5 s) al quitar un ítem, precio por persona, notas de incluye/no incluye |
| **Eliminar** | Slot "Traslados · Sin agregar" fijo; el título en mayúsculas "COTIZACIÓN" (la columna ya se explica sola); la losa negra del total mientras se explora |
| **Mover** | "Vista previa" como acción principal solo cuando hay al menos un ítem; "Guardar" deja de ser un botón (autoguardado + estado en la top bar) |
| **Drawer / modal** | Enviar al cliente (canal, mensaje) como hoja; nada más |

---

## 7. La idea del workspace retráctil, analizada con ojo crítico

### Lo que funciona
- **El principio es correcto:** el espacio se reorganiza según la tarea y nada desaparece, cada zona se *comprime a un estado útil*. Es el comportamiento de Xcode, Final Cut o Logic, no el de una web con drawers.
- **Mantiene la continuidad:** cambian las proporciones, no la página.

### Lo que no funciona como está planteado
1. **Los porcentajes están mal.** Las proporciones tienen que salir del *contenido*, no de la pantalla. Un 55% de copiloto a 1440px da 790px de texto ilegible; un 25% de cotización a 1280px da 320px. Si a 1920px ocupa 480px, no gana nada. → **Anchos en px con tope, y el workspace como único `1fr`.**
2. **Un resize continuo y automático destruye la productividad.** Si el layout cambia solo, las tablas vuelven a acomodar el texto, el vendedor pierde la memoria espacial ("el total estaba acá") y el clic cae donde antes había otra cosa. **Nunca se redimensiona algo que no pidió el usuario.** Tampoco mientras tiene el mouse o el foco dentro de una tabla.
3. **Los estados intermedios arbitrarios generan contenido a medias.** Una tabla a 413px no está diseñada para ningún ancho. → **Estados discretos con contenido diseñado para cada uno** (usando container queries), y transiciones animadas entre ellos.
4. **"Quote focus" no es una columna ancha.** Es la vista previa ocupando el workspace (§6).

### Presets (4 y nada más)

| Preset | Copiloto | Workspace | Cotización | Cuándo |
|---|---|---|---|---|
| **Equilibrado** (default) | 320 | 1fr | 320 | Arranque, uso general |
| **Investigar** | 56 riel | 1fr | 280 compacto | Grilla y tablas; `Ctrl 1` |
| **Conversar** | 440 | 1fr (mín. 600) | 64 riel | Pedido complejo o research; `Ctrl 2` |
| **Armar** | 56 riel | Vista previa del documento | 560 editor | Construir la propuesta; `Ctrl 3` |

Además: **pantalla completa del workspace** (`Ctrl Shift F`): los dos laterales pasan a riel mínimo. Sirve para una grilla de 60 × 6.

**Estados que hay que evitar:** dos laterales expandidos a la vez con el workspace por debajo de 600px; el copiloto por encima de 480px; cualquier layout sin el total visible; cualquier cambio automático sin una acción del usuario.

### Cómo se cambia de estado
- **Manual, siempre posible:** selector de 3 íconos en la top bar, atajos, clic en un riel mínimo (lo expande) y **arrastre de los separadores**.
- **El arrastre tiene snap:** proyección de momentum hacia el preset más cercano (fórmula de la skill: `current + (v/1000)·0.99/(1−0.99)`), rubber-band en los mínimos y máximos, y doble clic para volver al preset.
- **Contextual, pero siempre disparado por una acción explícita:** "Vista previa" → Armar. Escribir en `Ctrl K` con el copiloto en riel → se abre en Normal. **El agente empieza a trabajar con el copiloto en riel → el riel muestra progreso y badge, no se expande.**
- **Recordar el último preset** por usuario.

---

## 8. Motion

### Diagnóstico
- El prototipo anima `grid-template-columns` con una curva CSS fija de 250 ms. Eso es animación de **layout**, que no corre en el compositor, no se puede interrumpir con continuidad y va a trabarse con tablas de 150 celdas.
- Cerrar el copiloto usa `display:none`: **no hay transición de salida.**
- `--ease-spring: cubic-bezier(.34,1.56,.64,1)` no es un resorte: es una bézier con overshoot. No hereda velocidad ni se puede reorientar.
- No hay motion para lo que importa: agregar a la cotización, llegada de resultados, cambio de precio.
- Hay un `@media (prefers-reduced-motion)` que anula todo (bien), pero no existe el equivalente para `prefers-reduced-transparency`.

### Principios que se adoptan (skill apple-design)
1. Feedback en `pointerdown`, no en `click`.
2. **Todo se puede interrumpir:** se anima desde el valor presente y nunca se bloquea el input.
3. **Resortes para todo lo espacial;** curvas fijas solo para opacidad y color.
4. Coherencia espacial: se entra y se sale por el mismo camino, con `transform-origin` en el disparador.
5. Se anima solo `transform` y `opacity`. El layout se resuelve con FLIP.

### Implementación sugerida
`motion` (ex Framer Motion) por su prop `layout` (FLIP con resortes, interrumpible) y `AnimatePresence`. La View Transitions API sirve para los cambios de tab con elemento compartido, pero no se puede interrumpir con velocidad. Mínimo:

```tsx
// columnas: FLIP con resorte; el contenido cambia de densidad por container query
<motion.aside layout transition={spring.panel} data-state={copilotState} />
```

### Tokens de motion

| Token | Resorte / curva | Uso |
|---|---|---|
| `press` | 100 ms ease-out, `scale .97` | Botones, filas, celdas (en `pointerdown`) |
| `hover` | 120 ms ease-out, solo color/fondo | Nunca `translateY` en celdas |
| `spring.snappy` | damping 1.0 · response 0.25 | Indicador de tab, anillo de selección |
| `spring.default` | damping 1.0 · response 0.35 | Expandir filas, popovers |
| `spring.panel` | damping 1.0 · response 0.42 | Cambios de preset y columnas (**sin rebote**: un layout denso que rebota se ve gelatinoso) |
| `spring.sheet` | damping 0.85 · response 0.32 + velocidad heredada | Hojas y drawers movidos por gesto (mobile) |
| `spring.fly` | damping 0.9 · response 0.45 | Ítem que vuela a la cotización |
| `fade.in` / `fade.out` | 160 ms / 110 ms ease-out | Contenido que entra o sale (la salida es más rápida) |

### Coreografías

| Momento | Qué pasa | Detalle |
|---|---|---|
| **Expandir una columna** | Crece desde su borde interior; el workspace se comprime con el mismo resorte; el otro lateral se retrae a riel | `spring.panel`. El contenido de densidad nueva hace crossfade de 120 ms **cuando la columna cruza el umbral**, no al final. Nada se escala; blur 0. |
| **Contraer** | Lo mismo en espejo; el contenido se reduce a su versión de riel (ícono + dato clave) | Primero sale el texto (110 ms) y después se cierra el ancho |
| **Focus / unfocus (preset)** | Las tres columnas se mueven a la vez con un solo resorte | Si se interrumpe (otro preset a mitad de camino), se reorienta desde el valor presente |
| **Abrir el copiloto en overlay** | Desliza desde la izquierda 24px + opacidad, con sombra que crece | `spring.default`; scrim del 8% solo en overlay. z 40. |
| **Cerrar** | Mismo camino de vuelta | Sin `display:none` antes de terminar |
| **Cambiar de tab** | El indicador se desliza; el contenido entra desde la dirección de la tab (±16px) + opacidad | 200 ms. Si hay elemento compartido (fila GIG → encabezado), ese elemento hace FLIP y el resto hace fade. |
| **Seleccionar** | Anillo que aparece con `spring.snappy` (de scale 1.04 a 1) y barra flotante que sube 12px desde abajo | Feedback en `pointerdown` |
| **Expandir fila o tarjeta** | Altura con `spring.default`; el contenido interno entra 40 ms después | Las filas de abajo se desplazan con `layout` |
| **Mostrar detalles** | Igual que expandir fila; nunca un modal | |
| **Agregar a la cotización** | Un fantasma del precio vuela desde la fila hasta el slot (`spring.fly`); el slot se abre; el total hace crossfade de dígitos y el slot queda resaltado 700 ms | Deshacer disponible 5 s en la columna |
| **Eliminar un ítem** | El slot colapsa en altura (`spring.default`) y los de abajo suben | Deshacer 5 s; nunca confirmación modal |
| **Actualizar un precio** | Crossfade de dígitos (180 ms) + fondo tenue que se desvanece en 600 ms + flecha ↑↓ solo para el vendedor | **Nunca contar números hacia arriba**: el dinero que "gira" genera desconfianza |
| **Llegan resultados del agente** | Celdas de trama → valor con fade de 160 ms, stagger de 12 ms (tope total 300 ms) | **Nunca reordenar filas bajo el cursor:** los nuevos quedan abajo con una píldora "3 nuevos · Reordenar" |
| **Termina la búsqueda** | La línea de progreso se completa y se contrae a un resumen estático | 250 ms. Sin celebraciones. |
| **Cambia el estado de la IA** | Punto de estado: inactivo (gris) → pensando (pulso de opacidad a 1 Hz, sutil) → actuando (anillo de progreso) → listo (check 400 ms, después vuelve a inactivo) | Evitar pulsos lentos de ~0,2 Hz, que marean según la skill |

### Profundidad (z-index)
`0` fondo · `1` zonas · `10` encabezados sticky · `20` barra flotante de selección · `30` popovers y menús · `40` copiloto en overlay · `50` hojas y modales · `60` deshacer · `70` tooltips.

### Accesibilidad
- `prefers-reduced-motion`: solo crossfades, sin vuelo ni resortes.
- `prefers-reduced-transparency`: superficies sólidas.
- `prefers-contrast: more`: filos visibles.

---

## 9. Liquid Glass: estrategia de materiales

### Diagnóstico
El prototipo aplica `backdrop-filter: saturate(180%) blur(20px)` a la top bar, la barra de contexto, la cabecera del copiloto, el pie del copiloto y el dock. **En casi todos los casos no hay nada que se mueva detrás.** La top bar está sobre un fondo liso; la cabecera y el pie del copiloto están dentro de un panel opaco. Es blur decorativo: consume GPU y no aporta nada. **Esto está mal.**

Regla de la skill: *el material translúcido existe para que el contenido pase por debajo y se conserve el contexto.* Si no pasa contenido por debajo, el vidrio no es vidrio.

### Jerarquía

| Nivel | Material | Dónde | Por qué |
|---|---|---|---|
| **L0 Fondo** | Graphite cálido con luz ambiental (§11) | Detrás de las zonas | Da profundidad sin competir |
| **L1 Superficie** | Sólido, el más luminoso | **Workspace** | Datos densos: el blur perjudica la lectura de números |
| **L2 Superficie secundaria** | Sólido, un tono más bajo | **Copiloto y Cotización** (acoplados) | Texto y dinero: la confianza pide materiales sólidos |
| **L3 Vidrio** | `blur(16px) saturate(160%)`, fondo al 72% | **Encabezados sticky dentro del workspace** (tabs, encabezado de tabla, columna de fechas de la grilla) mientras hay scroll | Acá sí pasa contenido por debajo |
| **L4 Vidrio flotante** | `blur(24px) saturate(170%)`, fondo al 64%, filo de luz + sombra `sh-pop` | **Barra flotante de selección**, popovers de edición de tokens, menú `⋯`, paleta `Ctrl K`, **copiloto en overlay** | Flotan sobre contenido vivo |
| **L5 Modal** | **Sólido** + scrim del 30% | Enviar al cliente, confirmaciones de costo | Un formulario o una decisión cara no pueden tener el fondo moviéndose detrás |

### Respuestas puntuales
- **Copiloto:** sólido cuando está acoplado; vidrio flotante solo en overlay.
- **Workspace:** sólido. Vidrio solo en sus elementos sticky y flotantes.
- **Cotización:** superficie elevada sólida. Nunca vidrio: es dinero.
- **Top bar:** sólida (`surface` al 100%) mientras nada pase por debajo. Si en el futuro el workspace hace scroll bajo la barra, pasa a vidrio L3.
- **Tabs:** vidrio L3 **solo si quedan sticky con scroll por debajo**. Si no, sólidas.
- **Drawers:** vidrio L4 cuando se superponen; sólidos cuando empujan.
- **Modales:** sólidos.
- **Controles flotantes:** vidrio L4.

**Regla que no se negocia:** nunca vidrio sobre vidrio (la skill lo marca como falla de legibilidad). Si un popover se abre desde la barra flotante, el popover es sólido.

### ¿Más vidrio en mobile que en desktop?
**Sí.** En mobile el contenido pasa *siempre* por debajo del chrome (tab bar, mini-bar de la cotización, hojas con detents). Ahí el vidrio mantiene el contexto de verdad. En desktop, con las zonas lado a lado, casi nunca pasa nada por debajo.

---

## 10. Mobile y responsive

El prototipo tiene un único breakpoint que apila las tres zonas en vertical y recrea el problema original de 14 paneles. **Responsive: esto está mal.**

| Ancho | Layout |
|---|---|
| **≥ 1440** | Presets completos |
| **1280–1439** | Equilibrado = 300 · 1fr · 300 |
| **1100–1279** | Copiloto en riel por defecto; al abrirlo, **overlay** de vidrio (no empuja) · workspace · cotización 280 |
| **768–1099 (tablet)** | Workspace + **un** lateral alternable (Cotización por defecto). El copiloto es una hoja desde abajo con detents. |
| **< 768 (teléfono)** | Una superficie a la vez |

### Teléfono
```
┌─────────────────────┐
│ Pérez · Brasil  ⋯   │  ← barra de vidrio, el contenido pasa por debajo
│                     │
│  [superficie activa]│
│                     │
│ ┌─────────────────┐ │
│ │ A · 2 ítems  2.210 ▴│  ← mini-bar de la cotización (vidrio), siempre visible
│ └─────────────────┘ │
│  ◉ Copiloto  ▦ Espacio  ≡ Cotización │  ← tab bar flotante de vidrio
└─────────────────────┘
```
- **Default en teléfono = Copiloto.** Armar tablas en un teléfono es lento; dictar un pedido y aprobar propuestas es rápido. Los resultados se ven como filas compactas (no tarjetas) con "Ver en el espacio".
- **Grilla:** una matriz de 30 × 4 entra en 375px (60px de fecha + 4 × 72px). Sticky en la columna de fechas, con vidrio L3.
- **Cotización:** la mini-bar se expande a una hoja con detents (medio / completo). Se arrastra con `spring.sheet`, velocidad heredada, proyección de momentum y rubber-band.
- **Gestos:** swipe horizontal entre superficies **solo** desde el borde (para no pelear con el scroll horizontal de la grilla); tap sostenido en una fila = agregar.

---

## 11. Fondo

### Hoy
`--bg: #e9e7e3` plano (claro) y `#171615` (oscuro), con `--page #eceae6` alrededor del marco falso. Correcto pero sin profundidad, y las tres zonas en `#ffffff` puro contra un fondo cálido quedan frías.

### Propuesta: graphite cálido con luz de estudio
Sin azul, sin saturación y sin brillo. La luz viene "de arriba", como en un estudio fotográfico editorial.

**Claro**
```css
--ground:        #E6E2DB;                 /* piedra cálida */
--ground-light:  radial-gradient(120% 80% at 50% -10%, rgba(255,253,248,.70), transparent 60%);
--ground-shade:  linear-gradient(180deg, transparent 60%, rgba(40,34,26,.05));
--paper:         #FBFAF7;                 /* workspace: blanco cálido, no #fff */
--paper-2:       #F3F1EC;                 /* copiloto y cotización */
--ink:           #161512;
```
**Oscuro**
```css
--ground:        #0F0E0D;
--ground-light:  radial-gradient(100% 70% at 50% -20%, rgba(255,240,220,.06), transparent 55%);
--paper:         #1E1D1B;                 /* workspace: el más alto */
--paper-2:       #181715;
--ink:           #F2EFE9;
```
- **Sombras cálidas** (`rgba(40,30,20,…)` en claro), nunca negras neutras.
- **Grano opcional al 2%** (SVG noise en data URI) solo en el fondo, nunca sobre datos. Es lo que separa lo "editorial" de lo "SaaS".
- **Sin animación de fondo.**

### Conflicto que tenés que decidir vos
El brief pide *"NO azul"* y *"identidad propia, no copia de Apple"*, pero el 2026-09-10 se validó `--btn: #007AFF` (azul de sistema de Apple) como acento de los botones. **Las dos cosas no pueden convivir.** Opciones:
1. **Tinta como acción primaria** (píldora graphite `#161512` con texto blanco cálido). Es la más editorial y la más coherente con el monocromo, pero choca con `--accent`, que también es negro y gobierna datos. Habría que separar datos (rampa en graphite) y acción (tinta) por forma: la acción es píldora y el dato es celda.
2. **Un acento de marca Travel One**, cálido y poco saturado (bronce, arena oscura o terracota apagada), usado solo en botones. Mantiene la regla ya validada de "acento solo en botones".
3. **Mantener el azul.** Funciona, pero se lee como Apple y contradice el brief.

**Recomendación: la opción 2**, si Travel One tiene un color de marca; si no, la 1.

---

## 12. Densidad de información: dónde vive cada cosa

| Tipo | Ejemplos | Dónde vive |
|---|---|---|
| **Para decidir** | Total, delta contra el mejor, escalas, duración, fechas, por persona/total, reservable, restricciones | **Visible** en filas y celdas del workspace, y en la top bar |
| **Para profundizar** | Segmentos, conexiones, equipaje, condiciones, otras opciones del destino, log del agente | **Desplegable** en la misma fila o en el drawer del copiloto |
| **Técnica** | Proveedor (Ignav, LiteAPI, SearchApi), POS, llamadas, ms, caché, modelo de IA, confianza de estimación | **Contextual:** popover "Fuente" al pasar el mouse; POS solo si no es el default. **"Ignav + LiteAPI · reservable" como subtítulo de la grilla: sacar los nombres de proveedor.** |
| **Para el cliente** | Itinerario, hotel con foto, fechas, total por persona y total, incluye/no incluye, validez | **Vista previa / documento**, y la versión compacta en la columna de Cotización |
| **Para el vendedor** | Neto, markup, margen, redondeo, antigüedad del precio, alertas de vencimiento | **Columna de Cotización**, oculta con **modo cliente** |

---

## 13. Design system

### Tipografía
Hoy hay **11 tamaños** (9.5 · 10 · 10.5 · 11 · 11.5 · 12 · 12.5 · 13 · 13.5 · 14 · 24). Hay que consolidar en **6**:

| Token | Tamaño / interlineado / tracking | Uso |
|---|---|---|
| `display` | 28 / 1.1 / −0.02em, 600 | Total en modo Armar, título del documento |
| `title` | 17 / 1.25 / −0.01em, 600 | Encabezado de modo ("Fechas — GIG") |
| `body` | 13 / 1.45 / −0.005em, 400 | Texto, filas |
| `body-strong` | 13 / 1.45, 600 | Precios en filas, nombres |
| `caption` | 11.5 / 1.35 / 0, 450 | Meta, encabezados de columna |
| `micro` | 11 / 1.2 / +0.01em, 500 | Solo rótulos de celda de la grilla (**mínimo absoluto: 11px**) |

- **Números:** `SF / Inter` con `font-variant-numeric: tabular-nums`. **Sacar IBM Plex Mono de los precios:** hace que el dinero parezca código, que es lo opuesto a lo premium. La mono queda para códigos (IATA en tabla, números de vuelo, localizadores).
- **Mayúsculas espaciadas:** eliminarlas de VUELO, HOTEL, TRASLADOS, COTIZACIÓN y de los encabezados de tabla. Es uno de los patrones más reconocibles de interfaz generada por IA. Se reemplazan por `caption` en `text-2` con capitalización normal.
- **Fechas:** "sáb 20 sep", siempre con día de la semana (las restricciones se expresan por día). **Horarios:** 24 h, tabulares, con `+1` en superíndice si llega al día siguiente.
- **Precios:** moneda en `text-2` y más chica que la cifra (`US$` 11.5 · `1.240` 13/600). Decimales solo en el editor.

### Espaciado, radios, bordes y sombras
- **Espaciado:** base 4 → `4 · 8 · 12 · 16 · 24 · 32`. Nada de 5, 7, 9, 11 px (hoy aparecen todos).
- **Radios:** `6` celda y control chico · `10` fila, slot y campo · `14` zona · `18` flotante y hoja · `999` solo píldoras de acción y chips.
- **Bordes:** 0,5px de filo solo en superficies elevadas y controles; **separadores de tabla con 1px en `border` y nada más.** Sin bordes punteados (hoy: slot vacío, celda vacía, leyenda); el vacío se indica con trama o con texto `text-3`.
- **Sombras:** tres niveles cálidos (`sh-1` controles, `sh-2` flotantes, `sh-pop` popovers). **Las zonas acopladas casi no llevan sombra.**

### Color y semántica
- **Verde:** hoy significa margen, verificado, guardado, delta de ahorro y fin de rastro. **Demasiados significados.** Queda solo para *ahorro / delta favorable*. Verificado = peso tipográfico. Guardado = sin color.
- **Rojo apagado** (`#b4432f`): precio vencido, error, delta desfavorable.
- **Acento de acción:** ver §11. **Máximo un botón con acento visible por zona.** Hoy puede haber cuatro azules a la vez (Aplicar, Enviar, + del dock, Vista previa).

### Estados
| Estado | Tratamiento |
|---|---|
| Hover | Fondo `+1 tono` en 120 ms. En la grilla, cruz de fila y columna. |
| Presionado | `scale .97` en `pointerdown` + tono `+2` |
| Seleccionado | Anillo de 2px en tinta (celda) o fondo `accent-soft` + barra lateral de 2px (fila) |
| Activo (modo, tab) | Pastilla elevada del segmented |
| Deshabilitado | Opacidad 40% + `cursor: not-allowed` + **tooltip con el motivo** |
| Cargando | Trama diagonal sutil animada a 0,5 Hz en la celda o fila (skeleton con forma real, no barras grises genéricas). Botón: el texto se reemplaza por un punto de progreso sin cambiar el ancho. |
| Estimado | `~` + `text-2` + fondo al 60% |
| Vencido | Punto rojo apagado + "Re-cotizar" |
| Propuesto por IA | Glifo ✦ de 10px + anillo punteado **animado** hasta que se aplica o descarta (es el único uso aceptable de línea punteada: comunica "todavía no es real") |

### Íconos
Un solo set con trazo de 1.5px y 16/20px (Lucide o SF Symbols como referencia). Hoy conviven trazos de 1.5, 1.7, 1.9, 2 y 2.1.

---

## 14. Auditoría crítica: lo que está mal, sin vueltas

| Patrón | ¿Presente? | Dónde |
|---|---|---|
| **Imitación Apple en vez de principios Apple** | **Sí, grave** | Semáforos de ventana, blur sin contenido detrás, azul de sistema, dock tipo macOS. Es cosmética; los principios (interrupción, resortes, respuesta en `pointerdown`) no están. |
| **SaaS genérico** | Moderado | Mayúsculas espaciadas en rótulos, píldoras de estado, "★ oportunidad" |
| **Exceso de cards** | **Sí** | Tarjetas dentro de tarjetas: slot → rail; propuesta → rastro → copiloto; opciones alternativas → tabla → workspace; pesos → details → workspace |
| **Exceso de pills** | **Sí** | Chips de filtro, píldora de contexto, píldora "mejor valor", píldora de oportunidad, pasos del log en píldoras, input en píldora, botones en píldora |
| **Exceso de bordes** | Bajo | Resuelto con filos de 0,5px. Sobran los bordes punteados. |
| **Exceso de blur** | **Sí** | 5 superficies con blur y casi ninguna con contenido detrás |
| **Exceso de glass** | Sí, por la misma razón | |
| **Exceso de botones** | **Sí** | En el copiloto: ←, pin, ×, 4 del dock, Aplicar, Ver en grilla, Descartar, enviar = 11 controles para un hilo de 4 mensajes |
| **Exceso de información** | No en cantidad, **sí en volumen parejo** | Todo pesa lo mismo |
| **Mala jerarquía** | **Sí** | Tres zonas iguales; el total negro compite con el heatmap negro |
| **Elementos redundantes** | **Sí** | Dock = tabs; píldora "mejor valor" = modo de orden; dot plot = tabla; "Guardar" = autoguardado; "Editar búsqueda" = tokens editables |
| **Decisiones puramente decorativas** | **Sí** | Semáforos, manija de arrastre del dock que no arrastra, nodos de inicio y fin del rastro, ícono de 48px en la propuesta |
| **Parece importante y no lo es** | **Sí** | El dock flotante (z-index 8, sombra pop, centrado) es el elemento más "elevado" del copiloto y no hace nada que no hagan las tabs |
| **Patrones de interfaz generada por IA** | **Sí** | Mayúsculas espaciadas por todos lados, rastro con nodos punto-línea-punto, ícono grande en cuadrado redondeado, verde para "bien", cuatro verbos para una acción, mono para números |
| **Verbos inconsistentes** | **Sí, grave para productividad** | Cotizar / Elegir / Aplicar / + |

---

## 15. Puntajes del prototipo actual

| Área | Puntaje | Por qué |
|---|---:|---|
| **UX** | **66** | La arquitectura de 3 zonas resuelve el P0 (total siempre visible). Pierde por los 4 verbos, las restricciones que no se vuelven estado, la falta de deshacer y la falta de modo cliente. |
| **UI** | **68** | La base de tokens es sólida y la rampa del heatmap está bien corregida. Pierde por 11 tamaños tipográficos, mono en precios, mayúsculas espaciadas y cards dentro de cards. |
| **Productividad** | **58** | Faltan atajos reales, selección por teclado, la acción única de agregar, el orden sin reordenar bajo el cursor y la acción masiva. Los errores de datos (neto, fechas, por persona) generarían retrabajo. |
| **Arquitectura** | **72** | Las zonas y la idea de "un cerebro, tres superficies" son correctas. Pierde por tabs que mezclan niveles, falta de Hoteles y un modelo de cotización que no escala. |
| **Jerarquía** | **55** | No hay foco: tres superficies con el mismo peso y dos negros compitiendo. |
| **Composición** | **60** | El workspace recibe la menor proporción útil; hay 90px de chrome; la cotización tiene espacio muerto abajo. |
| **Motion** | **22** | Hovers y una transición de layout con curva fija; el cierre no anima; no hay resortes, interrupción ni coreografía de agregar, llegar o actualizar. |
| **Apple feel** | **50** | Se imitó la apariencia (semáforos, blur, azul) y no el comportamiento, que es lo que hace sentir a Apple. |
| **Premium feel** | **57** | La paleta cálida y el monocromo ayudan; la mono en el dinero, las mayúsculas y el blanco puro lo bajan a SaaS. |
| **Escalabilidad** | **40** | `QuoteSession` con 1 vuelo + 1 hotel; tabs fijas; slots fijos; sin opciones A/B/C ni pasajeros por tipo. |
| **IA / Copiloto** | **60** | El contrato (propone `QuoteAction[]`, no reserva) es muy bueno. La columna mezcla conversación, actividad, resultado y acción; no hay pedido fijado ni cancelación. |
| **Responsive** | **20** | Un breakpoint que apila todo. |
| **Promedio** | **~52** | Buena base arquitectónica con una ejecución todavía cosmética |

*(Producción está por debajo en todo, salvo en honestidad de datos: sigue siendo la página apilada de 14 paneles.)*

---

## 16. Propuesta final: la visión

### Layout final
```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ◆ Pérez · Brasil oct ▾ │ EZE→GIG·SSA·GRU  sáb 20 sep ±30d  7–10n  2ad  ⊘dom │ ● 3/8  ▢▣▢ ⋯│ 52px sólida
├────────────┬───────────────────────────────────────────────────────┬─────────────────┤
│ COPILOTO   │  Destinos     Fechas        Vuelos        Hoteles      │ A  B  +         │
│ ▾ Pedido   │  GIG ✓        sáb 20·7n ✓   LATAM ✓       —            │                 │
│  2 ad·≤2.5k│ ─────────────────────────────────────────────────────  │ ✈ EZE⇄GIG LATAM │
│  ⊘ domingo │  [grilla / tabla del modo activo]                      │   2 × 620  1.240│
│            │                                                        │ ⌂ Windsor 4★ 7n │
│ hilo       │   ◌ propuesta IA sobre la celda (−US$ 45)              │           970   │
│            │                                                        │ + traslado GIG  │
│ ▸ 1 propuesta                                                       │ ───────────────│
│            │  ┌──────────── barra flotante de vidrio ────────────┐  │ Neto      1.768 │
│ [Ctrl K …] │  │ LATAM 08:15 · US$ 1.240   [Agregar a A]   Esc   │  │ Margen 25%  442 │
│            │  └──────────────────────────────────────────────────┘  │ 2.210  USD      │
│            │                                                        │ [Vista previa]  │
└────────────┴───────────────────────────────────────────────────────┴─────────────────┘
  L2 sólida               L1 sólida, la más luminosa                     L2 sólida
```

### Comportamiento de las 3 columnas
Cuatro presets (Equilibrado, Investigar, Conversar, Armar) más pantalla completa del workspace. Anchos en px con tope; el workspace es el único `1fr`. Cada lateral tiene riel mínimo (56–64px) que nunca oculta su dato clave (estado del agente / total). Se cambia por selector, atajo, clic en riel o arrastre con snap. Nunca cambia solo sin una acción del usuario. Todo con `spring.panel`, interrumpible.

### Workspace
Tabs como embudo (Destinos → Fechas → Vuelos → Hoteles), con la elección debajo de cada una. La elección arrastra contexto con elemento compartido. Un único punto para agregar (barra flotante) y un único verbo. La IA llena y anota el workspace; nunca lo reemplaza.

### Copiloto
Pedido del cliente fijado arriba, hilo de conversación en el medio, bandeja de propuestas pendientes y el input abajo. La actividad es una línea en la cabecera. Las restricciones dichas en el chat se vuelven chips y estado. Se puede cancelar.

### Cotización
Un quote builder real: opciones A/B/C, ítems tipados, markup global con override, por persona y total, validez, re-cotizar, modo cliente y deshacer. En Armar, el workspace muestra el documento del cliente.

### Explorar (Fechas)
Heatmap por cuantil con mínimos marginales, cruz de hover, estimado vs. confirmado, restricciones rayadas, hasta 3 oportunidades anotadas y streaming de celdas.

### Comparar (Destinos)
Tabla con la ganadora marcada por columna, delta contra la mejor, hotel con nombre y puntuación, filas anidadas para las alternativas y una línea de explicación de la IA que cita columnas.

### Vuelos
Tabla con ida y vuelta, por persona y total, equipaje visible, detalle en la misma fila, ranking como orden, pesos plegados con resumen y fuente contextual.

### Motion
Resortes críticamente amortiguados para layout y un leve rebote solo para gestos. Respuesta en `pointerdown`. FLIP para columnas y para agregar a la cotización. Crossfade de dígitos. Nunca reordenar bajo el cursor. Interrupción total.

### Liquid Glass
Solo donde pasa contenido por debajo: sticky dentro del workspace, barra flotante de selección, popovers, `Ctrl K`, copiloto en overlay y todo el chrome de mobile. Zonas acopladas y modales, sólidos. Nunca vidrio sobre vidrio.

### Fondo
Piedra y graphite cálidos con luz radial de arriba, grano del 2% opcional, papel blanco cálido para el workspace y sombras cálidas. Sin azul (y decidir qué pasa con `--btn`).

### Mobile
Una superficie a la vez, con el copiloto como default; tab bar y mini-bar de la cotización en vidrio; hojas con detents y momentum; grilla de 30 × 4 que sí entra.

### IA
"Un cerebro, tres superficies": `Ctrl K` (entrada), copiloto (razonamiento) y anotaciones en el workspace (manos). Propone `QuoteAction[]` como diffs con precio; aplicar y descartar quedan en el historial. Convierte la conversación en restricciones. Explica citando columnas. Vigila que los precios elegidos no venzan. Redacta el texto para el cliente en la vista previa, con aprobación del vendedor. Nunca reserva ni rankea por su cuenta: el scoring sigue siendo determinista.

---

## 17. Roadmap

> Regla de orden: **P0 va antes que todo.** Sin el modelo de cotización nuevo y sin la máquina de layout, cada cambio visual se rehace.

### P0: cambios estructurales imprescindibles
1. **`QuoteSession v2`:** `options[] → items[]` tipados, pasajeros por tipo, neto/markup/venta por ítem, validez. Migrar `quoteReducer` con las acciones nuevas (§6). Conservar tests y agregar los de migración desde v1 (`HYDRATE`).
2. **Semántica de precios:** por persona vs. total, neto vs. venta y fechas del hotel derivadas del vuelo. Corregir los 4 errores del §0.
3. **Shell de 3 zonas en producción:** partir `page.tsx` (877 líneas) en `CopilotPane`, `Workspace` y `QuoteBuilder`. Ruta `/cotizacion/[id]` + `/cotizaciones`.
4. **Máquina de layout:** `layoutState` (preset + estado por columna) en un store propio, persistido. Anchos en px y container queries.
5. **Restricciones como estado:** `constraints[]` en la sesión, consumidas por grilla y tablas.

### P1: UX
1. Tabs como embudo + tab **Hoteles**.
2. Un solo verbo "Agregar" + barra flotante de selección + deshacer.
3. Top bar única con tokens editables y chips de restricción; quitar "Editar búsqueda" y "Guardar".
4. Destinos: ganadora por columna, delta, hotel con nombre, filas anidadas.
5. Vuelos: ida y vuelta, por persona y total, equipaje, detalle en la misma fila.
6. Fechas: mínimos marginales, cruz de hover, estimado vs. confirmado.
7. **Modo cliente.**
8. Atajos (`Ctrl 1/2/3`, `Ctrl K`, `Ctrl Shift F`, `Ctrl Shift M`) según la plataforma y navegación por teclado en grilla y tablas.

### P2: UI
1. Tipografía de 6 tamaños; precios en sans tabular; mono solo para códigos.
2. Eliminar mayúsculas espaciadas, semáforos, dock, pin, "←", dot plot con ≤5 destinos y píldoras redundantes.
3. Jerarquía de superficies (workspace L1, laterales L2) y total sin losa negra mientras se explora.
4. Semántica de color (verde = ahorro); **decidir el color de acción** (§11).
5. Espaciado base 4, radios 6/10/14/18/999, set de íconos único.
6. Fondo graphite cálido con luz.

### P3: Motion
1. Agregar `motion` y sus tokens (§8).
2. Transición de presets con FLIP y `spring.panel`, interrumpible.
3. Agregar a la cotización (vuelo del fantasma), eliminar con deshacer, crossfade de precio.
4. Llegada de resultados sin reordenar bajo el cursor; fin de búsqueda.
5. Cambio de tab con dirección + elemento compartido.
6. `reduced-motion`.

### P4: Liquid Glass
1. Sacar el blur de todo lo que no tiene contenido detrás.
2. Vidrio L3 en sticky del workspace; L4 en barra flotante, popovers, `Ctrl K` y copiloto en overlay.
3. `prefers-reduced-transparency` y `prefers-contrast`.
4. Medir el costo de `backdrop-filter` sobre la grilla con scroll (objetivo: 60 fps en la notebook de la usuaria).

### P5: Responsive
1. Breakpoints 1440 / 1280 / 1100 / 768.
2. Copiloto en overlay por debajo de 1100.
3. Tablet: workspace + un lateral alternable + hoja.
4. Teléfono: tab bar y mini-bar de vidrio, hojas con detents, momentum y rubber-band, grilla de 30 × 4.

### P6: IA
1. Unificar los 3 chats actuales (`TripBrief`, `GridInsight`, `ResearchResults`) en un solo hilo por cotización.
2. Separar conversación / actividad / propuestas / eventos (§4).
3. Propuestas `QuoteAction[]` como diffs anotados en el workspace + bandeja + historial.
4. Chat → restricciones.
5. Cancelación (`AbortController`) y costo estimado antes de cada corrida.
6. Explicación que cita columnas; vigilancia de precios vencidos; redacción para el cliente en la vista previa.

### P7: Polish
Estados vacíos con intención, skeletons con forma real, tooltips de motivo en deshabilitados, microcopy (voseo coherente, verbos concretos), revisión cuadro por cuadro de las transiciones, contraste AA en ambos temas, pruebas con vendedores reales midiendo el **tiempo hasta la primera cotización enviada**, que es la métrica que manda.

---

## Apéndice: decisiones abiertas para la usuaria
1. **Color de acción:** tinta, acento de marca Travel One o azul (§11).
2. **Default del teléfono:** Copiloto (recomendado) o Espacio.
3. **Opciones A/B/C** desde la v2 del modelo o más adelante (recomendado: desde la v2; migrarlo después sale caro).
4. **¿Hay un color o una tipografía de marca Travel One** que haya que respetar? Hoy el sistema es monocromo sin marca propia.
