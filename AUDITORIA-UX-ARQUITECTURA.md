# Auditoría visual, UX/UI y de arquitectura — Cotizador Travel One

**Fecha:** 2026-09-09
**Alcance:** código real (`src/`), sistema visual (`globals.css`), y comportamiento en vivo (dev server, 1440×900 y 1280×800, tema claro y oscuro).
**Método:** lectura completa de los 15 componentes + la ruta única, medición del DOM en runtime, y ejecución de una búsqueda real (Ignav en modo mock).
**Estado:** auditoría y propuesta. **No se implementó nada.**

---

## Resumen ejecutivo en 5 líneas

El motor es bueno. La interfaz no está a la altura del motor.

Detrás hay un sistema serio: multi-proveedor con capacidades declaradas, scoring determinista en USD, `QuoteSession` con reducer puro, streaming SSE, research con presupuesto de costo. Adelante hay **una sola página con catorce paneles apilados en orden fijo**, donde el vendedor recorre **2,4 pantallas de scroll para ver tres vuelos**, el **total de la cotización vive a 2051px del tope** (o sea: elegís un vuelo y no ves el precio), y la IA está **repartida en tres chats distintos que no comparten memoria**.

No hay que rehacer el motor. Hay que **darle una arquitectura de pantalla al producto**, que hoy directamente no tiene.

> **Ver también · [Sección M](#m-adenda--las-tres-superficies-de-exploración-el-cuadro-el-bot-y-el-research)** —
> auditoría de UI dedicada a las tres piezas diferenciales (el cuadro, el bot y el research),
> donde está el hallazgo más grave del sistema visual: **el heatmap de la grilla no tiene calor**
> (la diferencia entre "barato" y "medio" es de 3 valores RGB).

---

# A. DIAGNÓSTICO GENERAL

| Dimensión | Nota | Por qué |
|---|---|---|
| **UI (oficio visual)** | **6.5** | Los tokens, el monocromo y el modo oscuro están genuinamente bien resueltos. Pierde por escala tipográfica caótica (10 / 11 / 11.25 / 11.5 / 12 / 12.5px), clases CSS huérfanas que rompen en pantalla, y 214 bloques de `style={{}}` inline. |
| **UX (flujo de trabajo)** | **4.0** | Todo está disponible siempre, nada está priorizado nunca. El usuario elige entre dos puertas de entrada en competencia sin saber cuál usar. |
| **Arquitectura visual** | **3.0** | Una columna, `max-width: 1340px`, en una herramienta de escritorio. En un monitor de 1920 se desperdicia la mitad de la pantalla y aun así hay que scrollear. |
| **Navegación** | **2.0** | No existe. Una ruta (`/`) más `/configuracion`. Sin volver atrás, sin historial, sin URL por cotización, sin poder compartir un estado. |
| **Cotizador (armado)** | **3.5** | El objeto que estás construyendo es invisible mientras lo construís. `QuoteSummary` renderiza al final del scroll y sólo si ya elegiste algo. |
| **Búsqueda** | **5.0** | Potente de verdad (multi-aeropuerto, flex, POS, 3 submodos de calendario) pero expuesta como parámetros crudos en vez de intenciones. |
| **Comparación** | **6.0** | Lo mejor del producto. `DiscoveryGrid` (salida × noches) y `ScoringPanel` (4 rankings nombrados) son ideas correctas y bien ejecutadas. |
| **Pricing / margen** | **4.0** | El margen global vive en el header como un stepper de ±1%: un control planetario, sin fricción, que cambia en silencio todos los precios de la pantalla. Sin margen por ítem, sin redondeo comercial, sin margen por cotización. |
| **IA** | **4.0** | Backend fuerte (7 endpoints, anti-alucinación por FactSheet), superficie fragmentada: 3 chats, 3 hilos independientes, ninguna memoria compartida. |
| **Responsive** | **5.0** | No se rompe, pero tampoco aprovecha. Es la misma columna angosta en todos lados. |
| **Consistencia** | **4.0** | Dos sistemas de fecha conviviendo (`DateField` lindo en vuelos, `input[type=date]` crudo en hoteles), clases inventadas sin CSS, `button{}` global que hace primario a todo botón. |
| **Percepción premium** | **5.0** | El marco parece premium (tipografía, radios, monocromo). El contenido se lee como un panel de administración. |

**Promedio ponderado: 4.4 / 10.** Un motor de 8 dentro de una interfaz de 4.

---

# B. PROBLEMAS CRÍTICOS (priorizados)

### P0 — Crítico (rompe el trabajo diario)

**P0.1 · El total de la cotización es invisible.**
Medido en vivo: tras elegir un vuelo, la tarjeta "Presupuesto combinado" queda en `y = 2051px` con el viewport en `scrollY = 630`. `summaryVisibleNow: false`. El vendedor hace click en "Elegir esta" y **no recibe ninguna confirmación visual de qué pasó con el precio**. En una herramienta cuyo único output es un número, ese número está fuera de pantalla.

**P0.2 · Los resultados están enterrados bajo los formularios.**
`Vuelos` arranca en `y = 1173px`. Antes hay: título, Cotizaciones guardadas, Contame el viaje, y el formulario avanzado completo. Con 3 resultados la página mide 2141px (**2,4 pantallas** a 1440×900; **3,0 pantallas** a 1280×800). El vendedor scrollea hacia abajo para ver resultados y hacia arriba para cambiar la búsqueda, indefinidamente.

**P0.3 · Dos puertas de entrada compitiendo, sin jerarquía.**
"Contame el viaje" (IA) y el formulario manual se renderizan **siempre, uno encima del otro, ambos completos**. Nada dice cuál usar. Peor: si usás la IA, ésta **prefila el formulario de abajo** (`onPrefill`) — con lo cual ahora hay dos representaciones del mismo estado en pantalla que pueden divergir si tocás una.

**P0.4 · El foco de teclado es invisible en toda la aplicación.**
La única regla `:focus` del sistema es `input:focus, select:focus { outline: none; }`. Cero `:focus-visible`. Los botones no tienen ningún estado de foco definido. En una herramienta interna pensada para velocidad, **navegar con teclado es literalmente imposible de seguir con la vista**.

**P0.5 · El buscador de hoteles vuelve a pedir datos que el sistema ya tiene.**
`HotelResults` tiene su propio formulario con destino como texto libre ("Miami"), país ISO-2 a mano, y check-in/check-out en `input[type=date]` crudo. **No se autocompleta desde el vuelo elegido.** El sistema conoce destino y fechas, y aun así se las pide al humano. De ahí nace el aviso `dateMismatch` en el paquete: es un parche a un problema de diseño, no un feature.

### P1 — Importante

**P1.1 · La IA está fragmentada en tres chats sin memoria compartida.**
`TripBrief` (interpretar), `GridInsight` (chat sobre la grilla, hilo en estado local), `ResearchResults` (chat de refinamiento, hilo en `page.tsx`). Tres inputs, tres sets de chips, tres "Pensando…", cero contexto compartido. Si le explicaste algo al chat de la grilla, el chat del research no se enteró.

**P1.2 · Sin navegación ni persistencia de resultados.**
`QuoteSession` (intent + selección + markup) persiste en `localStorage`. Los **resultados** (`flights`, `hotels`, `discovery`, `research`, `calendar`) viven en ~15 `useState` sueltos en `page.tsx` y se pierden al refrescar. Recuperar una cotización guardada te devuelve los chips y la selección, pero **la lista de opciones desaparece**. No podés comparar dos cotizaciones, ni abrir una en otra pestaña, ni mandarle un link a un colega.

**P1.3 · El margen global es un control peligroso en un lugar cómodo.**
Stepper de ±1% en el header, siempre visible, sin confirmación. Recalcula en silencio todos los precios al cliente de toda la pantalla. Además convive con un campo "Markup %" por búsqueda de hotel que lo pisa. No hay margen por ítem, ni redondeo comercial (US$ 1.847 → US$ 1.850), ni margen fijo en dólares.

**P1.4 · Clases CSS inventadas que rompen visualmente.**
`matrix-legend`, `flabel`, `card-head-hint`, `ax-out` se usan en TSX y **no existen en `globals.css`**. Consecuencia visible que confirmé en pantalla: la leyenda de hoteles renderiza **"netocliente"** pegado, sin separación. A la inversa, `.columns` y `.matrix-grid` están definidas en CSS y no las usa nadie.

**P1.5 · El sistema de diseño se saltea a sí mismo.**
214 bloques `style={{}}` inline repartidos en 12 componentes (`ResearchResults` 41, `TripBrief` 27, `SearchForm` 25, `ScoringPanel` 24…). Cada tarjeta de resultado define sus propios bordes, radios y paddings a mano. No hay componente `Card`, `Chat`, `Chip` ni `Stat` reutilizable: hay clases CSS sueltas más improvisación local.

**P1.6 · `button {}` global convierte todo en botón primario.**
El selector de elemento aplica fondo `--accent` y píldora negra a **cualquier** `<button>`. Para que algo no grite hay que acordarse de `.secondary`/`.ghost`/`.link`. El default del sistema es "máxima jerarquía", que es exactamente al revés de lo que debería ser.

### P2 — Mejora

- **P2.1** Sin `prefers-reduced-motion`, con 6 animaciones y un shimmer infinito. Las filas entran con `animationDelay: idx*45ms` — con 20 resultados, el último aparece casi un segundo tarde.
- **P2.2** `transition: all` en `.segmented button` y `.chip` (fuerza al navegador a vigilar todas las propiedades).
- **P2.3** Cero `autoComplete` en toda la app.
- **P2.4** Cero `aria-live`. La grilla que se llena por streaming, los "Pensando…" y los errores no se anuncian nunca.
- **P2.5** Los triggers de `DateField` son botones **sin nombre accesible** (aparecen como `button` vacío en el árbol de accesibilidad).
- **P2.6** Contraste: `--text-3 (#93918b)` sobre `--surface (#ffffff)` ≈ **3,15:1**, por debajo del mínimo AA de 4,5:1 — y se usa en textos de 10–11,5px (fechas, hints, sublíneas de precio).
- **P2.7** Targets por debajo de 32px: steppers de margen (26px), chips de cabina (31px), "Opciones avanzadas" (26px).
- **P2.8** `DiscoveryGrid` explica su iconografía en un párrafo de 6 líneas al pie (✓, ★, directo/1e/2e, 🌙, ⚠, ·, —). Si una grilla necesita un manual de lectura, la grilla está mal codificada.
- **P2.9** Sin virtualización de listas (la guía sugiere virtualizar por encima de ~50 ítems).

### P3 — Nice to have

- Sin atajos de teclado.
- Sin estado vacío de bienvenida (la app arranca mostrando formularios).
- Sin skeletons en resultados: se usa `<p>Buscando vuelos…</p>` aunque `.skel` existe en el CSS y nadie lo usa.
- Sin favoritos/comparador lado a lado entre búsquedas.

---

# C. LO QUE ESTÁ DIRECTAMENTE MAL EN LA ESTRUCTURA ACTUAL (sin diplomacia)

**1. `page.tsx` no es una página: es la aplicación entera.**
877 líneas, ~20 `useState`/`useRef`, todos los handlers de búsqueda, todo el parseo SSE, y el render de los 14 paneles. No es "un componente grande": es que **no existe una capa de arquitectura**. Cada feature nueva desde febrero se resolvió igual — agregando un panel más abajo. Es deuda estructural con forma de scroll.

**2. El orden de la pantalla es el orden en que se programaron las features, no el orden en que se trabaja.**
`SavedQuotes → TripBrief → checkbox beta → ResearchRunner → ResearchResults → SearchForm → Calendar → DiscoveryGrid → GridInsight → Matrix → info → ScoringPanel → FlightResults → HotelResults → QuoteSummary`. Es un changelog renderizado. "Cotizaciones guardadas" ocupa la posición más valiosa de la pantalla y es lo que menos se usa.

**3. Un checkbox de investigación en la ruta principal de producción.**
`IA elige la estrategia (beta) — se mide vs. el orden determinista`, con un `title` que explica metodología de evaluación. Eso es instrumentación de desarrollo. El vendedor no tiene que elegir estrategia de orquestación entre dos búsquedas.

**4. Tres submodos de calendario expuestos como un `<select>`.**
"El mes (ITA)" / "Afinar fechas" / "Matriz ida×vuelta", explicados con un párrafo de 4 líneas que cambia según lo elegido. Son tres *implementaciones* del motor filtradas a la UI. El vendedor tiene una sola pregunta —"¿cuándo conviene viajar?"— y el sistema le pide que elija el algoritmo.

**5. Los checkboxes de proveedor están en el formulario del vendedor.**
"Google Flights / ITA Matrix / Apify", con una nota al lado que dice que a veces se ignoran. Eso es configuración de infraestructura y política de costo. No es una decisión de venta.

**6. Los precios de referencia (no reservables) se mezclan en la misma lista que los vendibles.**
Se distinguen con un badge gris "referencia" y, si abrís, un botón deshabilitado "Solo referencia". Estás poniendo precios que no podés vender **al lado y con el mismo peso visual** que los que sí. El riesgo comercial de cotizar el número equivocado es real, y la defensa es un badge de 10px.

**7. `page.tsx` limpia `discovery`, `calendar` y `matrix` en cada búsqueda.**
`searchFlights()` hace `setCalendar(null); setDiscovery(null); setMatrix(null)`. Click en una celda de la grilla ⇒ **la grilla desaparece**. Perdés el mapa exacto en el momento en que empezás a explorarlo, y para volver hay que rebuscar (y repagar).

**8. `.columns` existe en el CSS y nunca se usó.**
Alguien diseñó un layout de dos columnas y nunca se cableó. El sistema visual ya sabía que esto no debía ser una sola columna.

---

# D. LO QUE ESTÁ BIEN (no tocar)

1. **`QuoteSession` + `quoteReducer`.** Reducer puro, `recomputePackage` derivado, acciones explícitas, hidratación defensiva. Es la mejor pieza del repositorio y es **exactamente el sustrato correcto para que la IA sea orquestadora**. No lo toques: extendelo.
2. **Los tokens de color y el modo oscuro.** Dos temas completos, `color-scheme` correcto, script anti-flash, monocromo coherente. Verificado en vivo: el modo oscuro se ve bien de verdad.
3. **`DiscoveryGrid` (salida × noches).** Es el modelo mental correcto para el caso de uso real (duración flexible). Mejor que una matriz fecha×fecha. La idea se conserva entera.
4. **`ScoringPanel` con 4 rankings nombrados.** "Más barato / Mejor valor / Mejores horarios / Mejor en general" es la forma correcta de presentar un ranking a un vendedor: le da vocabulario para hablar con el cliente. Se conserva; sólo cambia de lugar.
5. **La honestidad del sistema.** `confirmado` vs `estimado`, `reservable` vs `referencia`, la traza "Qué hizo el research", el aviso cuando la IA cae a heurística, el confirm de costo antes de gastar. Esto es criterio de producto poco común y es un activo. **Conservar íntegro.**
6. **`DateField`.** El popover propio está bien hecho. El problema no es el componente: es que hoteles no lo usa.
7. **La disciplina de tipos y tests.** 424 tests, capacidades por proveedor, `priceUsd` como base. El backend está listo para una UI mejor.

---

# E. REDISEÑO DE LA ARQUITECTURA

## E.1 · El árbol propuesto

```
App
│
├── /                                  ← BANDEJA (hoy no existe)
│   ├── Buscar cotizaciones
│   ├── Cotizaciones recientes (grilla de tarjetas)
│   └── [ + Nueva cotización ]  ·  ⌘K en cualquier lugar
│
├── /cotizacion/[id]                   ← EL WORKSPACE (reemplaza a page.tsx)
│   │
│   ├── ▸ Barra de contexto (sticky, ~56px, colapsada por defecto)
│   │     "EZE → MIA · 20 sep · 7–10 noches · 2 adultos · US ▾"
│   │     expande → el formulario avanzado de hoy, en popover
│   │
│   ├── ▸ LIENZO (columna central, fluida, la única que scrollea)
│   │     modo EXPLORAR  → grilla salida×noches / calendario / comparar destinos
│   │     modo ELEGIR    → resultados + rankings + filtros
│   │     (las dos coexisten: la grilla se colapsa a una tira, no se destruye)
│   │
│   ├── ▸ RIEL DERECHO (sticky, ~340px) — LA COTIZACIÓN
│   │     Vuelo    [ elegido / vacío ]
│   │     Hotel    [ elegido / vacío ]
│   │     ── Neto · Margen · TOTAL AL CLIENTE ──
│   │     [ Vista previa ]  [ Guardar ]
│   │
│   └── ▸ COPILOTO (drawer derecho, 420px, sobre el riel, colapsable)
│         un solo hilo · propone acciones · nunca tapa el lienzo
│
├── /cotizacion/[id]/preview           ← lo que ve el cliente
│
└── /configuracion                     ← proveedores, márgenes, POS (ya existe)
```

## E.2 · Por qué cada zona

**Bandeja (`/`).** Hoy la app abre en "Nueva cotización" siempre. Un vendedor real abre su herramienta para *retomar* algo tanto como para empezar. La bandeja también resuelve que "Cotizaciones guardadas" hoy ocupa la mejor posición de la pantalla de trabajo sin merecerla.

**Barra de contexto.** Ésta es la jugada que mata los 1173px. El formulario deja de ser un objeto permanente y pasa a ser **el resumen de una decisión ya tomada**, expandible cuando hace falta. Patrón de Google Flights / Linear: el estado se lee de un vistazo, la edición es bajo demanda.

**Riel derecho sticky.** Resuelve el P0.1 de una. El total deja de ser un destino al que hay que scrollear y pasa a ser **un hecho permanente en pantalla**. Es un carrito de compras, y es el patrón correcto porque el trabajo es literalmente armar un carrito.

**Copiloto en drawer, no flotante.** Ver sección G.

## E.3 · Qué es qué (página / panel / drawer / modal)

| Elemento | Hoy | Debería ser | Por qué |
|---|---|---|---|
| Formulario de búsqueda | Tarjeta permanente | **Barra + popover** | Se toca al empezar y rara vez después |
| Grilla salida×noches | Tarjeta que se destruye | **Panel persistente y colapsable** | Es el mapa; no se tira al primer paso |
| Resultados de vuelo | Tarjeta al fondo | **Lienzo principal** | Es donde vive el trabajo |
| Rankings (`ScoringPanel`) | Tarjeta separada arriba | **Cabecera del lienzo** (3 tarjetas + "ver todo") | Es un atajo a los resultados, no otra sección |
| Hoteles | Tarjeta con su propio form | **Pestaña del lienzo, precargada del vuelo** | El destino y las fechas ya se saben |
| Resumen | Tarjeta al fondo | **Riel derecho sticky** | P0.1 |
| Cotizaciones guardadas | Tarjeta arriba de todo | **Bandeja `/`** | No es trabajo, es archivo |
| Chats de IA (×3) | Tres tarjetas | **Un copiloto** | P1.1 |
| Sliders de peso | Siempre visibles | **Popover "Ajustar prioridades"** | Se tocan una vez cada diez búsquedas |
| Checkboxes de proveedor | En el form | **`/configuracion`** | Es infraestructura |
| Checkbox "IA beta" | En el form | **Fuera de producción** | Es telemetría |
| Vista previa al cliente | No existe | **Ruta propia** | Es el entregable |

---

# F. REDISEÑO DEL COTIZADOR, etapa por etapa

Primero, una crítica al flujo que proponés:

> BUSCAR → EXPLORAR → COMPARAR → SELECCIONAR → ARMAR → AJUSTAR PRECIO → PRESENTAR → ENVIAR

**Son demasiadas etapas y son lineales, y el trabajo real no es lineal.** BUSCAR y EXPLORAR son el mismo acto. COMPARAR y SELECCIONAR también. Y sobre todo: **ARMAR no viene después de SELECCIONAR — ocurre al mismo tiempo**, porque elegir el hotel te cambia el total y te manda de vuelta a mirar vuelos. Ocho etapas lineales van a producir, otra vez, ocho paneles apilados.

**Propongo cuatro modos, con un bucle explícito en el medio:**

```
   ENCUADRAR ──▶ ┌─ EXPLORAR ⇄ ARMAR ─┐ ──▶ PRESENTAR
   (30 seg)      └────── el bucle ────┘      (1 click)
```

### 1 · ENCUADRAR
- **Objetivo:** convertir el pedido del cliente en un intent estructurado.
- **Visible:** una sola caja de texto grande + los chips de "Qué entendí" apenas hay interpretación.
- **Acciones:** interpretar (IA) · corregir chips · `⌘K` para ir directo si ya sabés la ruta.
- **Errores:** fecha pasada, IATA no resuelto, destino ambiguo → **chip en rojo con la corrección propuesta**, no un párrafo de advertencia.
- **IA:** acá es protagonista. Es el único momento en que la IA maneja la pantalla completa.
- **Termina cuando:** hay ruta + ventana + pax. Entonces **la caja colapsa a la barra de contexto** y el foco pasa al lienzo. Esa transición es la que hoy falta.

### 2 · EXPLORAR
- **Objetivo:** encontrar dónde está el precio (fecha, duración, aeropuerto, destino).
- **Visible:** la grilla salida×noches con su heatmap. Si hay 2+ destinos, comparación de campeones.
- **Acciones:** click en celda = cotizar esa combinación · "ampliar mes" · "probar otros aeropuertos".
- **Persistencia:** **la grilla no se destruye al elegir una celda.** Se colapsa a una tira horizontal arriba del lienzo, con la celda activa marcada. Volver es un click, no una búsqueda nueva.
- **IA:** propone movimientos concretos sobre la grilla ("3 días antes: −US$240"), no párrafos.

### 3 · ELEGIR + ARMAR (mismo lienzo, dos pestañas)
- **Objetivo:** elegir vuelo y hotel viendo el total todo el tiempo.
- **Visible:** arriba, 3 tarjetas de ranking (Más barato / Mejor valor / Mejor en general). Debajo, la lista con filtros. A la derecha, el riel con el total vivo.
- **Reservable vs referencia:** **separados**, no mezclados. Los vendibles en la lista; los de referencia en una franja aparte, "Precio de mercado — no vendible", visualmente atenuada. Que el precio equivocado no pueda copiarse por accidente.
- **Hoteles:** pestaña al lado de Vuelos, **precargada con destino y fechas del vuelo elegido**. Cero recarga manual. El `dateMismatch` deja de existir como problema.
- **Ajuste de precio:** el margen se edita **en el riel, sobre el total**, con margen por ítem y redondeo comercial. Sale del header.
- **Errores:** sin resultados ⇒ ofrecer la acción, no describir el problema ("Probá ±3 días" como botón).

### 4 · PRESENTAR
- **Objetivo:** producir el entregable.
- **Visible:** ruta propia `/cotizacion/[id]/preview`, sin controles internos, sin netos, sin márgenes: sólo lo que ve el cliente.
- **Acciones:** copiar como texto · PDF · link.
- **Nota:** el export sigue fuera de alcance hasta que lo pidas, pero **la ruta y el layout deberían existir igual**, aunque al principio sólo permita copiar texto. Es lo que convierte esto de "buscador" en "cotizador".

---

# G. ARQUITECTURA DE IA — la respuesta larga

## G.1 · Tu idea, criticada en serio

Proponés: **ventana flotante / AI workspace, separada del cotizador determinista.**

**Tu diagnóstico es correcto.** La IA hoy está desparramada: tres chats, tres hilos, siete endpoints, y cada panel se hizo su propio ayudante. Y tu principio de fondo — *el cotizador manda, la IA asiste, la IA nunca reserva* — es **el principio correcto** y hay que conservarlo tal cual.

**Tu solución específica, no.** Tres objeciones, en orden de gravedad:

**Objeción 1 — Una ventana flotante tapa exactamente aquello de lo que habla.**
El valor de esta IA es actuar *sobre la grilla y sobre los resultados*. Si flota por encima, oculta la evidencia en el momento de discutirla. El vendedor se va a pasar el día arrastrando la ventana para poder ver lo que la ventana le está explicando. Un drawer acoplado **reacomoda** el contenido en vez de taparlo; una ventana flotante **compite** con él. En una pantalla de 1440px sobra ancho: no hay ninguna razón para superponer.

**Objeción 2 — Una ventana flotante es un gestor de ventanas que vas a tener que construir vos.**
Arrastre, límites, handles de redimensión, z-order, posición recordada, colisión con el scroll, foco atrapado, qué pasa al achicar el navegador. Es mucho trabajo de infraestructura para cero valor de negocio. El motivo por el que Raycast o Spotlight flotan es que son **superposiciones globales del sistema operativo sobre aplicaciones ajenas**. Acá hay una sola aplicación y una sola tarea. La metáfora no se transfiere.

**Objeción 3 — la más importante — "IA" no es un lugar.**
Si la IA vive en una ventana, entonces cada resultado que produce tiene que *teletransportarse* al cotizador, y el vendedor tiene que cambiar de contexto para verificar que llegó bien. Estás creando un cuarto llamado IA. Lo que querés es **un colega que pueda señalar cosas en tu pantalla**. Un colega no vive en una ventana: aparece al lado tuyo, señala la celda, y te deja aceptar o rechazar.

Y hay una consecuencia práctica: en cuanto la IA vive aparte, **vuelve a ser un chatbot**. Va a describir lo que haría en párrafos, en vez de hacerlo. Es justo lo contrario del orquestador que pedís en el punto 6.

## G.2 · Las seis alternativas, evaluadas

| | Opción | Ventajas | Desventajas | Veredicto |
|---|---|---|---|---|
| **A** | Integrada en el cotizador | Contexto perfecto | Es lo que hay hoy: se multiplica por panel, sin memoria | ❌ Ya falló |
| **B** | Sidebar fija | Siempre presente, no tapa | Roba 350px permanentes al lienzo, que es lo que más falta | ⚠️ Cara |
| **C** | Drawer derecho colapsable | No tapa, ancho a demanda, acoplado al contexto | Necesita disciplina de un solo hilo | ✅ **Base** |
| **D** | Ventana flotante | "Se siente" potente | Tapa la evidencia; hay que construir un window manager | ❌ Rechazada |
| **E** | Workspace independiente | Espacio de sobra para razonar | Divorcia a la IA del objeto que modifica | ❌ Rechazada |
| **F** | Híbrido (barra + drawer + inline) | Cada superficie hace una sola cosa | Requiere un contrato de estado claro | ✅ **Recomendada** |

## G.3 · Mi propuesta ideal: **un cerebro, tres superficies**

La IA no es un panel. Es **una capa con tres puntos de contacto**, y un único hilo de memoria compartido:

### Superficie 1 — La barra de comando (`⌘K`) · la *boca* de la IA
Overlay global, invocable desde cualquier parte, **cero costo de pantalla permanente**.
Reemplaza a "Contame el viaje" como tarjeta fija. Acepta lenguaje natural ("2 personas a Brasil en octubre, barato, sin escalas largas"), acciones ("agregá FCO", "bajá a USD 4000") y navegación ("abrir cotización de Pérez"). Patrón Linear/Raycast, correcto para una herramienta de velocidad. Se cierra sola apenas ejecuta.

### Superficie 2 — El copiloto (drawer derecho, 420px, colapsable y fijable) · el *razonamiento*
**Un solo hilo por cotización.** Ahí viven: los pasos del bot en vivo (`ResearchRunner`), la explicación de por qué recomienda algo, la traza de costo, y la conversación. Empujá el contenido, nunca lo tapes. Colapsado por defecto; se abre solo cuando la IA tiene algo que decir; recuerda si lo fijaste.

### Superficie 3 — Las propuestas inline · las *manos*
**Ésta es la pieza que convierte chatbot en orquestador.**
La IA no escribe "convendría ampliar tres días". La IA **renderiza una propuesta sobre la grilla misma**:

```
┌─────────────────────────────────────────────┐
│ ★ Probé 3 días antes → US$ 1.240 (−US$ 240) │
│   1 escala · 14h · confirmado               │
│   [ Aplicar ]  [ Ver ]  [ Descartar ]       │
└─────────────────────────────────────────────┘
```

Un diff, no un párrafo. Con precio, con evidencia, aplicable y reversible en un click.

### El contrato que sostiene todo esto

**La IA propone `QuoteAction`s — las mismas acciones del reducer que ya usa el humano.**

```ts
type AIProposal = {
  summary: string;                 // "3 días antes, −US$240"
  actions: QuoteAction[];          // las MISMAS del quoteReducer
  evidence: { priceUsd, stops, confidence, source };
  cost?: { calls, provider };      // si hay que gastar, se avisa antes
};
```

Consecuencias, y son grandes:

1. **Todo lo que hace la IA se ve en la UI determinista.** No hay estado paralelo.
2. **Todo es reversible** (`undo` sobre el reducer).
3. **Todo es auditable**: cada cambio tiene autor (humano / IA) y evidencia.
4. **La IA no puede inventar precios** porque no escribe precios: dispara búsquedas cuyos resultados pasan por el mismo motor determinista de siempre.
5. **La IA nunca reserva** — no existe una acción que reserve.

Tu separación conceptual **cotizador determinista vs. capa inteligente se conserva intacta**. Lo que cambia es que la frontera no es *espacial* (una ventana aparte) sino *de permisos* (la IA propone, el reducer dispone). Que es mucho más fuerte y mucho más barato de construir.

### Cuándo se abre, cuándo se cierra
- **Se abre solo** cuando: el bot está corriendo, la IA tiene una propuesta con impacto (>US$100 o cambio de destino), o hay que repreguntar antes de gastar.
- **Se cierra solo** al aplicar una propuesta (el foco vuelve a la evidencia).
- **Nunca se abre** solo para saludar, ni para confirmar algo trivial.
- **Recuerda** su estado (abierto/fijado/ancho) por usuario.

### Qué NO mostrar en el copiloto
Nada que ya esté en la pantalla. Si la grilla muestra los precios, el copiloto **no los repite** — los señala. La regla: *el copiloto explica y propone; el lienzo muestra y decide.*

### El ejemplo tuyo, resuelto visualmente

> "Buscame una opción para 2 personas a Brasil en octubre, precio más bajo pero sin escalas demasiado largas."

1. `⌘K`, se escribe, Enter.
2. **Barra de contexto** se llena: `EZE → GIG, GRU, SSA · oct · 7–10 noches · 2 adultos`. Chips corregibles. Escala máx 4h aparece como chip de restricción.
3. Aviso de costo inline (no un modal): `3 destinos ≈ 18 consultas · [Buscar]`.
4. **Copiloto se abre solo** y muestra los pasos en vivo. **El lienzo se llena en paralelo** con la grilla por destino en streaming.
5. Terminado: el lienzo muestra los 3 campeones lado a lado con su gráfico. El copiloto escribe **tres líneas**, no tres párrafos, y ofrece: `[ Comparar los 3 ]  [ Profundizar en GIG ]`.
6. Click en un campeón ⇒ el lienzo pasa a ELEGIR con los resultados reales. **El riel derecho ya muestra el total.**
7. El copiloto deja una propuesta inline sobre la grilla: *"SSA sale −US$310 pero con 1 escala de 6h — supera tu límite de 4h. [Ver igual] [Ignorar]"*. **Honestidad activa**, que es la mejor cualidad que ya tiene este producto.

---

# H. FLUJO UX IDEAL — el recorrido completo

| # | Momento | Pantalla | Clicks |
|---|---|---|---|
| 1 | Abre la herramienta | Bandeja con recientes | — |
| 2 | `⌘K` + pega el pedido del cliente | Barra de comando | 1 |
| 3 | Revisa chips, corrige un IATA | Chips en línea | 1 |
| 4 | Confirma el costo | Aviso inline | 1 |
| 5 | Mira la grilla salida×noches | Lienzo · EXPLORAR | 0 |
| 6 | Click en la celda más barata | Lienzo (grilla → tira) | 1 |
| 7 | Elige vuelo del ranking "Mejor valor" | Lienzo · ELEGIR | 1 |
| 8 | Pestaña Hoteles (**ya precargada**) | Lienzo · ARMAR | 1 |
| 9 | Elige hotel | — | 1 |
| 10 | Ajusta margen sobre el total | Riel derecho | 1 |
| 11 | Vista previa | `/preview` | 1 |
| 12 | Copiar / enviar | — | 1 |

**Total: ~11 clicks, sin scroll obligatorio, con el total visible desde el paso 7.**

### Contra el estado actual

Hoy, para el mismo recorrido: elegir entre dos formularios, abrir el datepicker, buscar, **scrollear 1173px**, elegir, **scrollear 400px más**, re-tipear destino de hotel, re-tipear país, re-tipear check-in, re-tipear check-out, buscar hotel, elegir, **scrollear al fondo** para ver por primera vez el total. Aproximadamente **18–22 interacciones y ~3 pantallas de scroll**, con el número que importa oculto hasta el final.

**La mejora no es cosmética: es de la mitad del trabajo.**

---

# I. DISEÑO DE CADA PANTALLA

## I.1 · Bandeja (`/`)

- **Layout:** ancho completo, grilla de tarjetas `minmax(280px, 1fr)`.
- **Jerarquía:** `[+ Nueva cotización]` primario arriba a la izquierda; buscador al lado; recientes debajo.
- **Tarjeta:** cliente/etiqueta · ruta · fechas · **total en USD** · estado (borrador / enviada) · antigüedad.
- **Estados:** vacío ⇒ una sola llamada a la acción, no un formulario.
- **Responsive:** 3 col ≥1400 · 2 col ≥900 · 1 col <900.

## I.2 · Workspace (`/cotizacion/[id]`) — la pantalla principal

```
┌───────────────────────────────────────────────────────────────────┐
│ TRAVEL ONE   Pérez · Brasil oct        [guardado]  ⌘K  ⚙  ☾       │ 56px sticky
├───────────────────────────────────────────────────────────────────┤
│ EZE → GIG · 20 sep · 7–10 noches · 2 ad · US        [Editar ▾]    │ 48px sticky
├──────────────────────────────────────┬────────────────────────────┤
│  ◂ Explorar │ Vuelos │ Hoteles       │  COTIZACIÓN                │
│                                      │                            │
│  ┌ Más barato ┐┌ Mejor valor ┐┌ ... ┐│  ✈ AA · 08:15 → 22:40      │
│  │  US$ 1.240 ││  US$ 1.390  ││     ││    1 escala · confirmado   │
│  └────────────┘└─────────────┘└─────┘│    US$ 1.390          [×]  │
│                                      │                            │
│  [filtros: escalas · orden · +3]     │  🏨 Copacabana Palace      │
│  ─────────────────────────────────── │    7 noches · 4★           │
│  ▸ AA 08:15 → 22:40  1esc  US$1.390  │    US$ 980            [×]  │
│  ▸ LA 10:30 → 21:15  dir   US$1.520  │  ─────────────────────────  │
│  ▸ …                                 │  Neto        US$ 1.896     │
│                                      │  Margen 25%  US$   474  ▾  │
│  ── referencia (no vendible) ──      │  ╔═══════════════════════╗ │
│  ▹ US$1.180 · Google Flights         │  ║ TOTAL   US$ 2.370     ║ │
│                                      │  ╚═══════════════════════╝ │
│                                      │  [ Vista previa ] [Guardar]│
└──────────────────────────────────────┴────────────────────────────┘
                                        ▲ sticky, siempre visible
```

- **Lienzo:** único elemento con scroll. `min-width: 0` para que los textos trunquen.
- **Riel:** `position: sticky; top: 104px`. Nunca desaparece.
- **Copiloto:** entra desde la derecha *sobre el riel* (no sobre el lienzo), 420px, con `Esc` para cerrar y foco atrapado mientras está abierto.
- **Estados del riel:** slots vacíos con silueta ("Elegí un vuelo") — no ocultos. Que se vea qué falta.
- **Responsive:**
  - **≥1440** — lienzo + riel + copiloto conviven (el copiloto empuja el lienzo).
  - **1100–1439** — el copiloto se superpone al riel.
  - **900–1099** — el riel colapsa a una **barra inferior sticky** con el total y un chevron para expandir.
  - **<900** — una columna, riel como barra inferior, copiloto a pantalla completa. (Tablet es un caso de consulta, no de armado.)

## I.3 · Explorar (pestaña del lienzo)

- La grilla salida×noches ocupa el ancho completo del lienzo.
- **Iconografía codificada, no explicada:** hoy hay un párrafo de 6 líneas al pie. Reemplazar por una leyenda de 1 línea + tooltips. Si un icono necesita explicación permanente, cambiar el icono.
- **Nunca se destruye:** al elegir celda, colapsa a tira horizontal de 64px con la celda activa marcada.
- Propuestas de la IA aparecen **ancladas a la celda**, no en otro panel.

## I.4 · Vista previa (`/cotizacion/[id]/preview`)

- Cero cromo interno. Sin netos, sin márgenes, sin proveedores, sin badges de confianza.
- Layout de documento: encabezado de agencia, itinerario, hotel, total, condiciones.
- Acciones flotando fuera del documento: `[Copiar texto] [PDF] [Volver a editar]`.

---

# J. QUICK WINS (alto impacto, sin reconstruir)

Ordenados por *impacto ÷ esfuerzo*. Todo esto es de horas, no de semanas.

| # | Cambio | Arregla | Esfuerzo |
|---|---|---|---|
| **J1** | **`QuoteSummary` a `position: sticky` en una columna derecha** (o barra inferior fija como paso intermedio) | **P0.1** — el total deja de estar oculto | S |
| **J2** | **Precargar el form de hoteles desde el vuelo elegido** (destino, check-in, check-out, huéspedes) | **P0.5** + elimina `dateMismatch` | S |
| **J3** | **Añadir `:focus-visible` global** con anillo de 2px en `--accent` | **P0.4** — navegación por teclado | XS |
| **J4** | **Reordenar `page.tsx`**: resultados arriba, formularios abajo/colapsados; `SavedQuotes` a un popover del header | **P0.2** — mata ~600px sobre el fold | S |
| **J5** | **Colapsar `SearchForm` a una línea de resumen tras la primera búsqueda** | **P0.2/P0.3** | M |
| **J6** | **Reemplazar los 2 `input[type=date]` de hoteles por `DateField`** | Consistencia visible | XS |
| **J7** | **Crear las 4 clases CSS faltantes** (`matrix-legend`, `flabel`, `card-head-hint`, `ax-out`) | Bug visible "netocliente" | XS |
| **J8** | **Bloque `@media (prefers-reduced-motion: reduce)`** + cortar el stagger a 12 filas | P2.1 | XS |
| **J9** | **Subir `--text-3` a ≈`#6f6d67`** (llega a 4,5:1) y elevar los 10px a 11px | P2.6 · legibilidad | XS |
| **J10** | **Sacar de la UI** el checkbox "IA beta" y los checkboxes de proveedor → `/configuracion` | Ruido cognitivo | XS |
| **J11** | **Separar visualmente los precios de referencia** en su propia franja atenuada | Riesgo comercial | S |
| **J12** | **No destruir `discovery` al elegir celda** (colapsarla) | Pérdida de contexto + costo | S |
| **J13** | **`aria-label` en los triggers de `DateField`** + una región `aria-live="polite"` para errores | P2.4/P2.5 | XS |
| **J14** | **Neutralizar `button {}` global**: default `.secondary`, primario explícito con `.primary` | P1.6 · jerarquía | M |

> **J1 + J2 + J3 + J4 solos ya cambian la sensación del producto**, y no tocan ni el motor ni la IA.

---

# K. REDISEÑO MAYOR (lo que realmente vale la pena)

**K1 · Routing real y `id` de cotización.**
`/cotizacion/[id]`. URL compartible, historial, dos cotizaciones en dos pestañas, back del navegador funcional. Es el cimiento de todo lo demás.

**K2 · Layout de tres zonas.**
Contexto (sticky) + lienzo (scroll) + riel (sticky). Reemplaza la columna única. Rompe la maldición de "cada feature nueva = otro panel más abajo".

**K3 · Los resultados entran al estado persistido.**
Hoy `intent`/`selection` sobreviven al refresh y los resultados no. Guardar también el último `resultSet` (con TTL y marca de "precios de hace N minutos") hace que recuperar una cotización devuelva la cotización *entera*, y evita re-pagar búsquedas.

**K4 · Un solo copiloto con un solo hilo.**
Consolidar `TripBrief` + `GridInsight` + `ResearchResults` en una superficie con memoria compartida. Elimina tres implementaciones de chat.

**K5 · El contrato `AIProposal → QuoteAction[]`.**
La pieza que convierte la IA en orquestadora con red de seguridad. Requiere agregar `undo` al reducer y un campo de autoría por cambio.

**K6 · Biblioteca de componentes base.**
Hoy hay 214 `style={{}}`. Extraer: `Card`, `Stat`, `Chip`, `Chat`, `ProposalCard`, `PriceTag`, `EmptyState`, `Field`, `Sheet`. Sin esto, cada pantalla nueva se vuelve a improvisar.

**K7 · Sistema de precio de primera clase.**
Margen por ítem + margen por cotización + redondeo comercial + margen en USD fijo. Sacar el stepper del header. Mostrar neto/margen/total siempre en el riel.

**K8 · Modo presentación.**
`/preview`. Es lo que hace que la herramienta se llame cotizador y no buscador.

---

# L. ROADMAP VISUAL

### FASE 1 — Imprescindible *(quick wins; ~1 semana)*
`J1` total sticky · `J2` hoteles precargados · `J3` foco visible · `J4` reordenar · `J6` DateField en hoteles · `J7` clases faltantes · `J9` contraste · `J10` sacar controles de laboratorio · `J13` a11y básica.
**Resultado:** la misma app, la mitad del esfuerzo por cotización.

### FASE 2 — Importante *(estructura; ~2–3 semanas)*
`K1` routing + id · `K2` layout de tres zonas · `J5` barra de contexto · `J11` separar referencia · `J12` grilla persistente · `K6` componentes base (primera tanda).
**Resultado:** deja de ser una página y pasa a ser un producto.

### FASE 3 — Premium *(oficio; ~2 semanas)*
`K7` sistema de precio · `K8` vista previa · `K3` resultados persistidos · bandeja `/` · escala tipográfica ordenada · skeletons reales · `J14` jerarquía de botones · atajos de teclado.
**Resultado:** se percibe como herramienta profesional, no como panel interno.

### FASE 4 — IA avanzada *(~3 semanas)*
`K4` copiloto único · `⌘K` barra de comando · `K5` contrato `AIProposal` + `undo` + autoría · propuestas inline sobre la grilla · memoria por cotización · multi-turno real.
**Resultado:** la IA pasa de chatbot a orquestador.

> **El orden importa.** La Fase 4 **necesita** la Fase 2: sin el layout de tres zonas no hay dónde poner el copiloto, y sin routing no hay sesión a la que asociarle memoria. Construir la IA primero sería agregar un cuarto chat a los tres que ya hay.

---

# M. ADENDA — Las tres superficies de exploración: el cuadro, el bot y el research

> Esta sección se agregó después de la primera entrega. Las secciones A–L tratan estas tres
> piezas a nivel de arquitectura (dónde van); acá se auditan **como UI** (cómo se ven, qué
> comunican y por qué fallan), con su rediseño concreto.

Las tres son el corazón diferencial del producto: es lo que un cotizador común no tiene.
Y las tres tienen el mismo defecto de fondo: **muestran el proceso en vez de mostrar la respuesta.**

---

## M.1 · EL CUADRO (`DiscoveryGrid`, `FlightMatrix`, `FlightCalendar`)

### El problema grave: el heatmap no tiene calor

Los tres componentes usan idéntico esquema de niveles:

```ts
lowCut = min + span/3;   midCut = min + 2*span/3;
// → is-cheap | lvl-low | lvl-mid | lvl-high
```

Y esos cuatro niveles mapean, en el sistema monocromo, a:

| Nivel | Token | Color real (claro) |
|---|---|---|
| `is-cheap` | `--accent` | `#121211` — negro |
| `lvl-low` | `--accent-soft` | `#edecea` — casi blanco |
| `lvl-mid` | `--surface-2` | `#f0efec` — casi blanco |
| `lvl-high` | `--surface` | `#ffffff` — blanco |

**La diferencia entre "barato" y "medio" es de 3 valores RGB.** Son visualmente el mismo color. La rampa completa de la grilla es, en la práctica: blanco, blanco, blanco, y una única celda negra.

**Consecuencia:** el cuadro contesta una sola pregunta —"¿cuál es la más barata?"— que ya está contestada en texto arriba del cuadro (`Más barato US$ 1.240`). **Todo el motivo de existir de una grilla, que es ver la forma del paisaje de precios, está anulado por la paleta.** Hoy el cuadro es una tabla de precios con un ganador marcado, no un mapa.

### Y además la rampa está invertida

`lvl-low` (la banda barata) es **el más claro** de los tres grises, y `is-cheap` (la celda más barata de todas) es **negro**. La escala no es monótona: va de claro-barato a claro-caro, y de golpe salta a negro para el mínimo. No hay forma de aprender a leerla porque no sigue una regla.

### Terciles del rango es la estadística equivocada

`min + span/3` divide el **rango crudo**. Una sola celda cara —una fecha con tarifa de US$4.000 en una ventana donde todo lo demás está en US$1.200–1.500— estira `max` y hunde a *todas* las demás en `lvl-low`. Un outlier apaga el mapa entero. Para 30×4 = 120 celdas, corresponde bandear por **cuantiles** (por posición en el ranking), no por proporción del rango.

### Una celda de 40px con diez variables visuales

`DiscoveryGrid` mete en un botón de ~40×64px: precio · `✓` verificado · `★` oportunidad · escalas (`directo`/`1e`) · `🌙` nocturno · `⚠` autoconexión · color de nivel · `outline` azul si es *bestValue* · `opacity 0.35` si no se calculó · `opacity 0.5` si hay otra moneda. Los glifos secundarios van a **9px**.

Y después, al pie, un párrafo de **seis líneas** explicando la iconografía. Regla simple: **si una grilla necesita manual de lectura, la grilla está mal codificada.**

### Detalles que rompen el sistema

- **Emojis en un diseño estrictamente monocromo.** `🌙`, `⚠`, `★`, `💡`, `🏨`, `🤖` se renderizan con la fuente de emoji del sistema, **a todo color**. Es el único lugar donde entra color al diseño, y entra por accidente.
- **`title` nativo como tooltip.** El detalle de cada celda (`Salida 20 sep · 7 noches · vuelta 27 sep · vendible US$… · directo · 14h`) va en el atributo `title`: aparece recién al segundo, sin estilo, sin estructura, y no existe en touch.
- **La columna sticky no se despega.** `.mx-rowhead` tiene `background: var(--surface)` — el mismo fondo de la tarjeta. Al scrollear en horizontal, las celdas pasan *por debajo* sin ninguna sombra ni borde que marque el borde fijo.
- **`--accent, #4b9fff`**: hay fallbacks a azul en `DiscoveryGrid` (`outline` de *bestValue*) y en `PriceChart` que nunca se aplican, porque `--accent` siempre está definido. Son restos de otro sistema de color.
- **Tres cuadros, tres modelos mentales.** Calendario (mes × días), Discovery (salida × noches), Matriz (ida × vuelta). Comparten el CSS `.mx-*` pero tienen ejes distintos, leyendas distintas y párrafos al pie distintos. El vendedor tiene que reaprender a leer la pantalla según qué opción del `<select>` eligió cinco minutos antes.

### Rediseño del cuadro

1. **Rampa monótona de 5 bandas por cuantil.** Un solo gradiente donde **más oscuro = más barato**, sin saltos: `#ffffff → #e8e6e1 → #cfccc5 → #a8a49b → #121211`. Cinco pasos perceptibles de verdad. La celda más barata se distingue con **anillo de acento**, no cambiando su lugar en la rampa.
2. **Leyenda de escala de una línea**, con los tres números que faltan: `US$ 1.180 ─────▮▮▮───── US$ 2.640 · mediana US$ 1.520`. Eso convierte "US$ 1.390" de un número suelto en un juicio ("está en el tercio bueno").
3. **Celda = 1 dato primario + 1 slot secundario.** Precio grande. Un solo glifo de calidad (escalas). *Verificado* pasa a ser **tratamiento de borde**, no un carácter `✓`. Nocturno, autoconexión y moneda se van al hover.
4. **Hover card real** (posicionada, con estructura, con las dos fechas y el desglose) en lugar de `title`.
5. **Un solo componente de cuadro** con el eje conmutable (`mes` / `salida×noches` / `ida×vuelta`). Misma celda, misma leyenda, mismo hover. Se aprende una vez.
6. **Sombra en el borde sticky** al scrollear.
7. **Sin emojis:** los glifos se dibujan en SVG con `currentColor`, como el resto de los íconos del sistema.
8. **La leyenda de 6 líneas se borra.** Queda una línea + hover.

---

## M.2 · EL BOT (`ResearchRunner`)

### Es un log de desarrollo puesto en la superficie de trabajo

Cada paso muestra: palanca · destino · `N confirmada(s)` · `mejor US$X` · nota · racional con `💡` · y **`12 llam · 8.3s`**.

Las llamadas consumidas y los milisegundos transcurridos son **observabilidad**, no producto. El vendedor no toma ninguna decisión con ese dato, y está renderizado con el mismo peso visual que el precio.

### El log se interpone entre vos y la respuesta

En `page.tsx`, `ResearchRunner` se renderiza **antes** que `ResearchResults`. `steps.map()` no tiene tope: una escalera de 12 movidas son ~720px de bitácora **empujando el resultado hacia abajo** en una página que ya mide 2.400px. Terminás scrolleando a través del razonamiento para llegar a la conclusión.

### No hay progreso, y la operación tarda ~50 segundos

Mientras corre, lo único que aparece es un texto estático de 12px en `--text-3`: `Investigando…`. Sin spinner, sin barra, sin "movida 3 de ~8", sin tiempo estimado. **Para una espera de casi un minuto, la pantalla no se mueve.** El vendedor no sabe si el sistema está trabajando o colgado — y por la nota operativa del proyecto, esa espera es real y conocida.

### No se puede cancelar — y es una operación paga

`runResearchStream` hace `fetch` **sin `AbortController`**. Lanzaste un research que gasta llamadas de Ignav y no hay botón de detener. Es especialmente inconsistente porque la búsqueda de vuelos *sí* tiene `searchSeq` para invalidar resultados viejos: el cuidado existe en el flujo barato y falta en el caro.

### El bloque "Valor de la exploración" es un informe de A/B test

> *"Llegó a la mejor tarifa en 3 movida(s); el orden determinista habría necesitado 5. La IA fue más eficiente."*

Es la evaluación de tu propio algoritmo, renderizada en el espacio de trabajo del vendedor. Junto con el checkbox *"IA elige la estrategia (beta) — se mide vs. el orden determinista"*, el producto le está pidiendo a la persona que vende viajes que participe de tu experimento.

### Dos superficies compitiendo por contar lo mismo

`ResearchRunner` muestra los pasos en vivo. `ResearchResults` muestra, al pie, **otra** traza ("Qué hizo el research") con chips y presupuesto. Misma información, dos renderizaciones, ambas en pantalla a la vez.

### Detalles

- **El punto de estado codifica sólo por color** (`--success` vs `--warn`), en 8px. En claro son `#2f6250` y `#6c6963`: a ese tamaño, indistinguibles — y para daltonismo, nada. El texto ya dice "saltado", así que el punto es ruido decorativo.
- **`opacity: 0.7`** en los pasos saltados baja el contraste de texto que ya estaba en `--text-3`.

### Rediseño del bot

1. **Por defecto, una sola línea de estado, no un log:**
   `⟳ Explorando GIG · movida 3 de 8 · mejor hasta ahora US$ 1.240 ▾ [Detener]`
   Con barra determinada (la escalera conoce su largo) y el mejor precio **actualizándose en vivo**. Ése es el único número que le importa a alguien que espera.
2. **`[Detener]` de verdad** — `AbortController` en el stream. Innegociable en una operación paga de un minuto.
3. **El log detallado va colapsado detrás del `▾`**, y **dentro del copiloto**, no en el lienzo.
4. **Fuera de la UI del vendedor:** `llam`, `ms`, el bloque de métrica directed-vs-determinista y el checkbox beta. A telemetría.
5. **Una sola traza.** Se elimina el "Qué hizo el research" duplicado de `ResearchResults`.
6. **El racional de la IA se conserva** (es valioso y honesto) pero como una línea por movida, sin emoji, dentro del detalle colapsado.

---

## M.3 · EL RESEARCH (`ResearchResults`)

### Cinco sistemas de información en una sola tarjeta

Dentro de un `.card flush` conviven, separados apenas por `borderTop`:
1. "Campeón por destino" — grilla `auto-fit` de tarjetas
2. `PriceChart` — gráfico de barras
3. "Por destino" — un bloque por destino, cada uno con **su propia** grilla de top-3
4. El chat de refinamiento
5. La traza + presupuesto

Con 4 destinos: 4 tarjetas de campeón + 1 gráfico + 12 tarjetas + chat + traza ≈ **1.500–2.000px dentro de una sola tarjeta**, sin pestañas, sin colapsar, sin jerarquía.

### Cada campeón se muestra dos veces

El campeón de un destino aparece en "Campeón por destino" **y otra vez** como primera tarjeta del top-3 de ese mismo destino. Mismo precio, misma fecha, distinto estilo (`emphasis` vs no). El vendedor ve la misma opción dos veces y tiene que deducir que es la misma.

### El gráfico esconde justo lo que debería revelar

```ts
const pct = Math.max(6, Math.round((i.usd / max) * 100));
```

Barras escaladas **desde cero** sobre una serie de varianza angosta. Con precios de US$1.240 / US$1.390 / US$1.520, las barras miden **82% / 91% / 100%**: prácticamente iguales. La diferencia comercial (US$280, y por dos pasajeros son US$560) se renderiza como una diferencia visual despreciable.

**El gráfico existe para fundamentar la recomendación de la IA y hace exactamente lo contrario: aplana la evidencia.** Y no tiene eje, ni referencia de escala, ni valor máximo.

### Tarjetas para una tarea de comparación

`ComboCard` apila tres líneas de 12px en `--text-2` (hotel, escalas/duración/proveedor, fechas) bajo un precio de 17px. Comparar cuatro destinos significa leer cuatro párrafos de gris chico **en posiciones desalineadas**, porque cada tarjeta tiene distinto largo de contenido.

Comparar es una tarea de **columnas alineadas**. Las tarjetas son el formato equivocado para el único trabajo que esta pantalla tiene.

### Detalles

- **Dieciséis botones "Ver esta combinación"** idénticos y secundarios, sin acción primaria, sin forma de comparar dos, sin poder marcar favoritos.
- **Chips falsos:** la traza usa `className="chip"` con `pointerEvents: "none"` — se ven exactamente igual que los chips que sí son botones (los del chat, los de cabina). Un mismo objeto visual con dos significados.
- **Estado vacío en prosa:** *"Probá ampliar la ventana o el rango de noches, o revisá los destinos."* Tres sugerencias, cero botones, y cada una obliga a scrollear a otro panel para ejecutarla.
- **Sin ordenar ni filtrar.** La decisión de *no* hacer un ranking cruzado entre destinos es analíticamente correcta y hay que conservarla — pero la UI no ofrece ninguna alternativa: no podés ordenar los campeones por total, ni filtrar "sólo directos", ni fijar dos lado a lado.

### Rediseño del research

1. **Tabla de comparación, no tarjetas.** Es el cambio de mayor impacto de toda esta sección:

   | Destino | Total v+h | Vuelo | Hotel | Escalas | Duración | Salida | |
   |---|---|---|---|---|---|---|---|
   | **GIG** ★ | **US$ 2.210** | 1.240 | 970 | directo | 9h 40 | 20 sep · 7n | ▸ |
   | SSA | US$ 2.380 | 1.390 | 990 | 1 esc | 12h 10 | 22 sep · 7n | ▸ |
   | GRU | US$ 2.640 | 1.520 | 1.120 | directo | 8h 55 | 21 sep · 8n | ▸ |

   Columnas alineadas, ordenable por cualquiera, `tabular-nums`. El ojo baja por una sola dimensión y compara. **Y se sigue respetando el principio de no rankear entre destinos**: el orden es una herramienta de lectura del vendedor, no un veredicto del sistema.

2. **Expandir en la fila.** El top-3 de cada destino sale al abrir la fila (`▸`), no como 12 tarjetas más. Un destino abierto por vez.

3. **Gráfico honesto: dot plot, no barras.** Las barras tienen que arrancar en cero; si querés mostrar diferencias en una serie angosta, el formato correcto es un **dot plot sobre un eje compartido** con mínimo y máximo rotulados. Muestra el delta —que es la variable de decisión— sin mentir sobre la proporción.

   ```
   US$ 1.200 ├────────────────────────────────────┤ US$ 1.600
              ●GIG        ●SSA              ●GRU
              1.240       1.390             1.520
   ```

4. **El campeón se muestra una sola vez.** Es la fila. Se elimina la duplicación.

5. **El chat se va al copiloto.** Es el tercer chat de la app (ver P1.1 y sección G).

6. **Estado vacío accionable:** `[+3 días de ventana]` `[+2 noches]` `[Aflojar escalas]` como botones que ejecutan, no como prosa que describe.

7. **Acción primaria por fila** (`Cotizar`) y **selección múltiple** para comparar dos destinos lado a lado.

---

## M.4 · El hilo común de las tres

| | Hoy muestra | Debería mostrar |
|---|---|---|
| **Cuadro** | Una tabla de precios con un ganador marcado | Un **mapa** donde se ve la forma del precio |
| **Bot** | La bitácora del algoritmo | El **progreso** y el mejor precio hasta ahora |
| **Research** | Todo lo que encontró, en tarjetas | Una **comparación** ordenable |

Las tres tienen dentro la información correcta. Las tres la presentan con el formato equivocado, y las tres exponen el proceso interno con el mismo peso visual que el resultado. **La corrección no requiere tocar el motor: es enteramente de presentación.**

---

# Las tres respuestas

### 1 · ¿La estructura actual del Cotizador es la correcta?

**No.** Y el problema no es estético: es que **no hay estructura**. Hay una ruta que renderiza catorce paneles en el orden en que se fueron programando. El síntoma medible es que el total de la cotización —el único output del producto— está a 2051px del tope de la página, fuera de pantalla en el momento exacto en que se decide.

La causa raíz es que cada feature de los últimos meses se resolvió igual: agregando un panel más abajo. Eso funcionó cinco veces. A la catorce, dejó de funcionar.

### 2 · ¿Cómo debería organizarse idealmente?

**Tres zonas persistentes en vez de catorce paneles secuenciales:**

- **Contexto** (barra sticky): qué estoy buscando. Colapsado, editable a demanda.
- **Lienzo** (columna central, único scroll): explorar ⇄ elegir ⇄ armar, como bucle y no como escalera.
- **Cotización** (riel derecho sticky): qué llevo y cuánto sale. **Nunca desaparece.**

Más `⌘K` como entrada universal y `/cotizacion/[id]` como unidad de trabajo con URL propia.

Y un cambio de mentalidad: **el formulario no es un objeto permanente, es el resumen de una decisión ya tomada.** Ahí se ganan las tres pantallas de scroll.

### 3 · ¿La IA debería vivir en una ventana flotante separada?

**No — pero tu instinto sobre el problema es correcto, y el principio que querés proteger hay que protegerlo.**

Acertás en que la IA hoy está desparramada y necesita una identidad única. Acertás en que el cotizador debe seguir siendo determinista y mandar. Ese principio se conserva entero en mi propuesta.

Donde no coincido es en que la solución sea *un lugar aparte*. Una ventana flotante:
- **tapa exactamente la evidencia** de la que la IA está hablando (y la evidencia es todo el valor);
- **te obliga a construir un gestor de ventanas** —arrastre, z-order, resize, posición recordada— por cero valor de negocio;
- y, lo más grave, **la vuelve a convertir en chatbot**: si vive aparte, describe lo que haría en vez de hacerlo.

**Mi propuesta: un cerebro, tres superficies.**
- **`⌘K`** — la boca. Entrada universal, costo de pantalla cero.
- **Copiloto en drawer derecho** — el razonamiento. Un solo hilo por cotización. **Acoplado, no flotante**: empuja el contenido, nunca lo tapa.
- **Propuestas inline sobre la grilla** — las manos. *"3 días antes: −US$240 · [Aplicar] [Descartar]"*. Diffs con evidencia y precio, no párrafos.

Todo sostenido por un contrato: **la IA propone `QuoteAction`s, las mismas del reducer que ya usa el humano.** Así la frontera entre determinismo e inteligencia deja de ser *espacial* (una ventana) y pasa a ser *de permisos* (la IA propone, el reducer dispone). Es más fuerte, es más barato, y es lo que realmente convierte a la IA en el orquestador que pedís en vez de en un chat más.

Ya tenés el `quoteReducer` para hacerlo. Esa pieza —la mejor del repositorio— fue construida para exactamente esto.

---

## Anexo · Evidencia medida en runtime

```
Viewport 1440×900, tema claro, 3 resultados de vuelo (Ignav mock)

  Altura del documento .............. 2141 px  (2,4 pantallas)
  Altura a 1280×800 ................. 2406 px  (3,0 pantallas)
  Primer resultado de vuelo en y= ... 1173 px
  "Presupuesto combinado" en y= ..... 2051 px   ← fuera de pantalla
  Visible al elegir vuelo ........... false
  Controles interactivos ............ 42
  Elementos sticky .................. 1  (sólo el header)
  Ancho de página ................... 1340 px sobre 1440 disponibles

Sistema visual
  Reglas :focus en toda la app ...... 1   → "outline: none"
  Reglas :focus-visible ............. 0
  Bloques prefers-reduced-motion .... 0
  Usos de transition: all ........... 2
  Atributos autoComplete ............ 0
  Regiones aria-live ................ 0
  Bloques style={{}} inline ......... 214  (en 12 componentes)
  Clases usadas en TSX sin CSS ...... 4   (matrix-legend, flabel,
                                           card-head-hint, ax-out)
  Clases CSS definidas sin uso ...... 2   (.columns, .matrix-grid)
  Tamaños de fuente distintos <13px . 6   (10 / 11 / 11.25 / 11.5 / 12 / 12.5)
  Contraste --text-3 sobre --surface  ≈3,15:1  (AA pide 4,5:1)
  Targets por debajo de 32px ........ 7
```

---

*Auditoría basada en el estado del repositorio al 2026-09-09 (commit `3b3e35d`), con verificación en vivo sobre el dev server.*
