# Auditoría general del Cotizador — 2026-10-04

> Insumo para armar después el plan de implementación. **No se tocó código.**
> Método: lectura directa del código actual (`master`, commit `ae42399`), memoria del proyecto,
> auditorías previas y el grafo de graphify (que está al 10-sep y ya no refleja el copiloto ni el motor F0–F8).
> Cada hallazgo indica si está **verificado en código** o es **hipótesis a confirmar**.

---

## 0. Resumen en un minuto

**Estado base:** `tsc --noEmit` limpio · 837 tests en 99 archivos, todos verdes · `npm run lint` **no funciona** (no hay ESLint configurado; `next lint` abre un asistente interactivo).

**Stack real:** Next.js 15.5 (App Router) + React 19 + TypeScript 5.7 + Zod + Vitest. **Sin base de datos**: todo persiste en archivos locales (`.quotes/`, `.cache/`, `.metrics/`, `.runtime-settings.json`) y `localStorage`. Dos sidecars Python (ITA Matrix y Google Flights). IA por OpenRouter (Kimi K2). Servidor MCP propio con 10 tools.

**Providers activos hoy** (según `.env.local`; no hay `.runtime-settings.json`): `ignav` (vendible, `IGNAV_ENV=sandbox`), `skiplagged` (referencia), `travelpayouts` (calendario). Hoteles: LiteAPI. **ITA Matrix, Google Flights y SearchApi están apagados.**

**Lo más importante que encontré:**

1. **El calendario no muestra precios de ITA porque ITA no está en la cadena.** Con la configuración actual la grilla "mes × noches" se llena con Ignav + 15 % de margen, y el calendario de solo ida con Travelpayouts (dato cacheado de Aviasales). Aun prendiendo ITA, hay 5 causas más que separan el número del de la web (§4).
2. **La API no tiene autenticación efectiva.** El middleware exige una clave que el front nunca envía: hoy está abierta; si se configura la clave, se rompe toda la interfaz. Bloquea cualquier deploy (§2, S1).
3. **Ignav, la única fuente vendible, no tiene timeout ni reintentos**, y el timeout del agregador no cancela nada (§3).
4. **El "kit" de providers existe pero casi nadie lo usa**: 8 implementaciones copiadas de fetch + timeout, 3 copias del normalizador, y el calendario de Skiplagged (300 líneas + tests) está sin conectar (§3).
5. **Casi no hay logs**: 3 `console.*` en todo `src/` y 34 `catch` vacíos. Diagnosticar un provider hoy es a ciegas (§3).
6. **El copiloto no tiene memoria de conversación ni elige herramientas**: rutea por regex a 5 endpoints de un solo turno, y solo sabe devolver texto + 3 tipos de propuesta (§6).
7. **Hoteles está a medio camino**: hay búsqueda y hotel por campeón en el research, pero sin habitaciones, niños, régimen, cancelación, filtros ni integración al copiloto (§5).

---

## 1. Mapa de arquitectura (cómo funciona hoy)

```
Copiloto (CopilotPane)  ──┐
Barra de pedido (TopBar) ─┼─► useSearchController.ts (1609 líneas, todo el estado)
Formulario (SearchForm) ──┘        │
                                   ├─► /api/ai/*            parse-intent, suggest-destinations,
                                   │                        grid-chat, explain, explain-research
                                   ├─► /api/flights          búsqueda combinada (aggregate + multiSearch)
                                   ├─► /api/flights/discovery   grilla salida×noches (SSE)
                                   ├─► /api/flights/calendar    tira 1-D solo ida
                                   ├─► /api/flights/verify | compare-markets | compare-structures | price-context
                                   ├─► /api/quote/research   "bot de vuelos" (researchDirector, SSE)
                                   ├─► /api/hotels           LiteAPI
                                   └─► /api/quote            guardar/recuperar cotización
```

- **Copiloto** = `src/lib/copilot/thread.ts` (reducer del hilo + `routeInput`) + `autonomy.ts` (niveles Manual/Asistido/Automático) + la mitad inferior de `useSearchController.ts`. La IA nunca calcula números: narra sobre un *factsheet* validado.
- **Bot de vuelos** = `src/lib/quote/`: `planResearch` → `researchDirector` (escalera de estrategias con presupuesto) → `runResearch` (ejecuta `runMonthDiscovery` por movida) → `researchPool` (ranking por destino) → `researchHotel` (suma 1 hotel por campeón).
- **Providers** = `src/lib/flights/providers/*` registrados en `registry.ts`; `annotate.ts` les agrega procedencia + USD; `aggregate.ts` (búsqueda) y `dateSearchOrchestrator.ts` (fechas) aplican breaker + métricas.
- **Calendario** = tres motores distintos: `calendar` (1-D), `discovery` (salida×noches, modos "mes" y "afinar") y `matrix` (ida×vuelta).

---

## 2. Tarea 1 — Auditoría de features recientes

Alcance: commits del 24-sep al 03-oct (motor F0–F8b, Skiplagged, multi-city spike, scoring con equipaje, backtracking del director, fixes de IA/research, copiloto con autonomía).

### 🔴 Críticos

| ID | Hallazgo | Evidencia | Fix propuesto |
|---|---|---|---|
| **S1** | **API sin autenticación efectiva.** `middleware.ts` exige `x-api-key` si `API_SECRET_KEY` está definida, pero ninguna llamada del front la envía (`postJson`, `fetch` de autosave, settings, cotizaciones). Hoy la variable está vacía → todo `/api/**` abierto, incluido `PUT /api/settings` (cambia margen y proveedores) y las búsquedas pagas. Si se define, la UI entera responde 401. Las páginas (`/cotizacion/[id]`, `/cotizaciones`, `/configuracion`) nunca se protegen. | [middleware.ts:60-73](src/middleware.ts:60), [useSearchController.ts:119](src/app/useSearchController.ts:119), [settings/route.ts:43](src/app/api/settings/route.ts:43) | Sesión por cookie (login simple de agencia) validada en middleware para páginas **y** API; la `x-api-key` queda solo para el MCP. Comparación en tiempo constante. **Precondición de deploy**; en uso local el riesgo es bajo. |
| **P1** | **Ignav sin timeout ni reintentos.** `ignavClient.search` y `getBookingLinks` hacen `fetch` crudo. El agregador pone un timeout de 30 s, pero su `AbortSignal` no llega al provider (`FlightProvider.search` no recibe `signal`), así que la request sigue viva y la conexión queda colgada. | [client.ts](src/lib/flights/client.ts) (`ignavClient.search`), [aggregate.ts:129-131](src/lib/flights/aggregate.ts:129) | Migrar Ignav a `httpJson` (ya existe, con timeout, `Retry-After` y errores tipados) y agregar `signal` opcional al contrato `search`. |
| **A1** | **Ajustes del chat re-corren el bot pago sin respetar la autonomía.** `handleRefine` dispara `runResearchStream` ante cualquier ajuste reconocido, también en modo **Manual** ("nada corre solo"). No hay tope de gasto por cotización en ningún nivel; en Automático cada oferta que se abre dispara una verificación paga. | [useSearchController.ts:931-933](src/app/useSearchController.ts:931), [:1401](src/app/useSearchController.ts:1401) | Pasar el re-run por `proposeOrRun` (misma política que la búsqueda) y sumar a `AutonomyPolicy` un tope de llamadas pagas por cotización con contador visible. |
| **C1/C2** | **Calendario con precios no comparables a ITA** y grilla que mezcla estimados sin margen con vendibles con margen. Detalle en §4. | §4 | §4 |

### 🟠 Medios

| ID | Hallazgo | Evidencia | Fix propuesto |
|---|---|---|---|
| **P4** | **El body puede forzar cualquier provider, habilitado o no.** `/api/flights` resuelve `providers` con `flightProviderById` sobre el registro completo. Efecto real hoy: el formulario trae `useGflights: true` por defecto, así que cada búsqueda llama al sidecar de Google Flights que está apagado (falla, y a los 3 fallos abre el circuito). También permite forzar fuentes pagas. | [flights/route.ts:70-78](src/app/api/flights/route.ts:70), [planToForm.ts](src/lib/quote/planToForm.ts) (`useGflights: true`) | Intersecar lo pedido con `enabledFlightProviders()`; que el formulario tome sus defaults de `/api/flights/providers`. |
| **P5** | **Resultados vacíos se cachean** igual que los buenos (20–60 min) y **no hay dedupe de requests en vuelo**: dos pedidos idénticos simultáneos pagan dos veces. El cache en memoria no tiene tope ni limpieza; el de disco solo borra al leer. | [cache.ts](src/lib/cache.ts), [persistentCache.ts](src/lib/persistentCache.ts) | TTL corto para vacíos (1–2 min), mapa de promesas en vuelo por clave, LRU con tope, barrido de vencidos al arrancar. |
| **P6** | **Histórico de precios duplicado y con I/O bloqueante.** En las rutas de fecha el provider se anota dos veces (`enabledFlightProviders()` ya aplica `withAnnotations` y `cachedSearcher` lo vuelve a envolver) → cada búsqueda escribe sus observaciones dos veces. `price-history.jsonl` ya pesa **15 MB**, se escribe con `appendFileSync` en el camino de la request y `price-context` lo lee entero con `readFileSync`. Los duplicados además sesgan los percentiles de "¿es buen precio?". | [dateSources.ts:33](src/lib/flights/dateSources.ts:33), [registry.ts](src/lib/flights/providers/registry.ts) (`enabledFlightProviders`), [priceHistory.ts:29,66](src/lib/flights/priceHistory.ts:29) | Hacer `withAnnotations` idempotente (marca en el provider), escritura asíncrona en lote, índice por ruta o rotación mensual. |
| **P9** | **Los streams no ven la cancelación del cliente.** `streamMonthDiscovery` y el research siguen verificando celdas (pagas) después de que el usuario cancela o cierra la pestaña. | [discovery/route.ts:120-165](src/app/api/flights/discovery/route.ts:120) | Propagar `req.signal` al pipeline y cortar entre movidas/celdas. |
| **A2** | **Un solo booleano `copilotBusy` para operaciones concurrentes.** La recomendación automática tras la búsqueda y la pregunta automática al abrir una oferta pueden solaparse: el `finally` de la primera libera el estado mientras la otra sigue. `copilotPhase` nunca vuelve a "esperando" y `explainFlightsChat` no lo setea (el orbe muestra la fase anterior). | [useSearchController.ts:1298-1314](src/app/useSearchController.ts:1298), [:1361-1381](src/app/useSearchController.ts:1361) | Contador de operaciones o cola serial del copiloto; fase derivada de la operación activa. |
| **A3** | **Aviso falso "Sin vuelos para esa búsqueda"** después de armar una grilla, si antes hubo una búsqueda normal: `flightSearched` queda en `true` y la búsqueda en modo calendario vacía `flights`. | [useSearchController.ts:1496-1504](src/app/useSearchController.ts:1496), [:702](src/app/useSearchController.ts:702) | Emitir la nota solo cuando la búsqueda que terminó fue de vuelos (guardar el tipo junto al `searchEpoch`). |
| **A4** | **El copiloto no recuerda la conversación.** Cada llamada a la IA manda solo la pregunta + datos de pantalla; el hilo no viaja. "¿Y el segundo?" no se puede responder. El ruteo es por regex (`routeInput`), no lo decide el modelo. | [thread.ts:143-157](src/lib/copilot/thread.ts:143) | Ver §6 (endpoint único con tools e historial acotado). |
| **Q1** | **`useSearchController.ts` tiene 1609 líneas** y concentra búsqueda, research, hoteles, cotización, copiloto y autonomía. Sus funciones no están memoizadas → todo el árbol re-renderiza en cada cambio de estado. Es además el archivo que más cambió en los últimos commits (riesgo de regresión). | [useSearchController.ts](src/app/useSearchController.ts) | Partir en hooks por dominio (`useFlightSearch`, `useResearch`, `useCopilot`, `useQuoteBuilder`, `useOfferInsights`) sin cambiar comportamiento, con tests del reducer del copiloto. |
| **Q2** | **Lint inexistente.** No hay config de ESLint ni dependencia; hay comentarios `eslint-disable` que no desactivan nada. La regla de trabajo "correr lint después de cada tarea" hoy no se puede cumplir. | `package.json`, salida de `next lint` | Configurar ESLint (flat config + plugin de Next + `react-hooks`) como primer commit del plan. |
| **AI1** | **Cliente OpenRouter frágil.** Sin reintento ante 429/5xx, sin `response_format` JSON (se parsea a mano), `HTTP-Referer` fijo a `localhost`, y `lastLlmUsage` es una variable global de módulo compartida entre requests. | [openrouter.ts:22,71](src/lib/ai/openrouter.ts:22) | Un reintento con backoff, `response_format: json_object` donde aplique, uso devuelto por llamada (no global). |
| **E1** | **Mensajes de error que culpan al provider equivocado.** Las rutas de calendario, grilla, research y búsqueda usan siempre `mapIgnavError`: si falla ITA o LiteAPI, el usuario lee "Ignav tuvo un problema". | [discovery/route.ts:109](src/app/api/flights/discovery/route.ts:109), [calendar/route.ts:186](src/app/api/flights/calendar/route.ts:186) | Un único `mapProviderError(providerId, code)` y que `ApiError` lleve `providerId`. |

### 🟡 Menores

- **Etiqueta `source: "ai"` en una respuesta de reglas** (la pista de "puedo ajustar el pedido…"). [useSearchController.ts:1439](src/app/useSearchController.ts:1439).
- **Comentarios que contradicen el código:** `thread.ts` dice "lo que gasta nunca se dispara solo" (ya no, por autonomía); `annotate.ts` afirma cobertura que dependía de un bypass ya corregido.
- **`annotateResult` usa `"AR"` como mercado por defecto** cuando falta, mientras la agencia opera con `US`. [annotate.ts](src/lib/flights/annotate.ts).
- **`offerTag` y varias notas escriben "US$" sobre `priceUsd ?? price`**: con moneda no-USD y sin tasa, el número está en otra moneda. [autonomy.ts:105](src/lib/copilot/autonomy.ts:105).
- **Validación de id divergente:** la ruta acepta mayúsculas y `_`, el store solo minúsculas y `-`. Seguro, pero confuso.
- **Escrituras no atómicas** (`writeFileSync` directo) en cotizaciones y settings: un corte a mitad deja el JSON roto.
- **Posibles cotizaciones duplicadas por autosave** *(indicio, sin confirmar)*: en `.quotes/` hay pares con la misma etiqueta creados con minutos de diferencia. Si un guardado está en vuelo y llega otro cambio antes de recibir el id, se crean dos archivos. [useAutosave.ts:84-90](src/lib/quote/useAutosave.ts:84).
- **Campos espejo `@deprecated`** en `FlightResult` (`priceUsd`, `kind`, `confidence`…) todavía son los que lee casi todo el código; e `ignavId` sigue en el tipo genérico.
- **`services/gflights-sidecar/sidecar.log` está versionado**; hay 24 `.md` en la raíz del repo.
- **Hidden-city (F8b)** quedó detrás de flag y apagado (`SKIPLAGGING_ENABLED=false`): correcto, sin observaciones.

### Correcciones a la memoria del proyecto

Dos bloqueantes anotados el 21-sep **ya están resueltos** en el código: el presupuesto del director ahora cobra `strategy.estimateCost(ctx)` (no el `8` fijo), y el id de candidato del pool ya incluye la fuente.

---

## 3. Tarea 2 — Providers: diagnóstico y unificación

### 3.1 Estado por provider

| Provider | Activo | Timeout | Reintentos | Usa `httpJson` | Observaciones |
|---|---|---|---|---|---|
| **ignav** (vendible) | ✅ | ❌ ninguno | ❌ | ❌ | `IGNAV_ENV=sandbox`. Errores de red sin detalle. |
| **skiplagged** | ✅ | 20 s | ✅ (429) | ✅ | Único bien hecho. Su calendario (`skiplaggedCalendar.ts`) **no está conectado a nada**. |
| **travelpayouts** | ✅ | propio | ❌ | ❌ | No es un provider real del registro: se habilita por `includes("travelpayouts")`. Cache de ~7 h sobre dato que ya viene cacheado. |
| **liteapi vuelos** | ❌ | 60 s | ❌ | ❌ | Matriz nativa devuelve 403 (falta add-on). |
| **itamx** | ❌ | 80 s / 120 s | ❌ | ❌ | Sidecar. Ver §4. |
| **gflights** | ❌ | 30 s | ❌ | ❌ | Sidecar; suele venir vacío por el muro anti-bot. El formulario lo pide igual (P4). |
| **searchapi** | ❌ | 20 s | ❌ | ❌ | La key viaja en la URL (query string). |
| **apify** | ❌ | propio | ❌ | ❌ | Parkeado. |
| **LiteAPI hoteles** | ✅ | 15 s | ❌ | ❌ | Fuera del registro, sin breaker ni métricas. |

### 3.2 Problemas transversales (verificados)

1. **Duplicación:** `providers/kit/` ofrece `httpJson`, `defineProvider` y `normalize`, pero `httpJson` lo usa solo Skiplagged, `defineProvider` **nadie**, y `normalizeSegment`/`normalizeLeg`/`num` están copiados en `client.ts`, `itamx.ts` y `kit/normalize.ts`. El bloque "AbortController + setTimeout + try/catch → ApiError" está escrito 11 veces.
2. **Sin observabilidad:** 3 `console.*` en todo `src/`; 34 `catch` vacíos o con solo un comentario. Las métricas por provider viven en memoria y se pierden al reiniciar. El `requestId` existe en el tipo pero casi nadie lo completa.
3. **Errores silenciosos de sidecars:** `/calendar` de ITA devuelve `{days: [], error}` con HTTP 200 y el cliente ignora `error` (lo trata como "sin precios"). `/calendar-native` y `/search` sí lo leen.
4. **Timeouts que no cancelan** (P1) y timeouts de respaldo de hasta 240 s en fuentes de referencia.
5. **Vacíos cacheados** y sin dedupe en vuelo (P5).
6. **Breaker por cantidad de vacíos:** 5 vacíos seguidos abren el circuito 60 s. Una ruta sin vuelos reales (legítimo) puede apagar un provider sano.

### 3.3 Propuesta de unificación (sin cambiar comportamiento)

- **Paso 1 — transporte único:** todo provider llama por `httpJson` (timeout, `Retry-After`, errores tipados, `signal`). Agregar reintento con backoff + jitter para 5xx y errores de red, solo en operaciones idempotentes.
- **Paso 2 — logger estructurado:** `log.provider({ requestId, provider, op, status, ms, count, error })` en una línea JSON por llamada, con nivel por variable de entorno. Sin secretos ni URLs con keys.
- **Paso 3 — errores:** `ApiError` con `providerId` y `retryable`; un mapeador único para mensajes en español.
- **Paso 4 — normalización:** una sola `normalizeLeg`/`normalizeSegment`; borrar las copias.
- **Paso 5 — métricas persistentes** (jsonl rotado) y panel de salud en `/configuracion` con el último error real por provider.
- **Falta definir con vos:** qué síntoma concreto te está fallando (el brief dejó "[provider y síntoma]" sin completar). Con la config actual, lo que puedo afirmar es P1, P4 y el calendario.

---

## 4. Tarea 3 — Calendario: por qué no coincide con ITA Matrix

Ordenado de mayor a menor impacto. Las causas 1–3 solas explican diferencias de decenas de dólares.

### Causa 1 — ITA no participa (verificado)

Con `FLIGHTS_PROVIDERS=ignav,skiplagged,travelpayouts`:

- **Grilla mes × noches:** `runMonthDiscovery` solo arma barridos nativos para `gflights` e `itamx`; ninguno está habilitado, así que cae directo al *fallback* vendible: Ignav, hasta 40 búsquedas centradas en la fecha, **con el 15 % de margen incluido** y POS `US`. [monthDiscovery.ts:172-237](src/lib/flights/monthDiscovery.ts:172)
- **Calendario solo ida:** la cascada es gflights → liteapi → itamx → travelpayouts → ignav; el primero habilitado con datos es **Travelpayouts**, que es un cache de Aviasales de hasta 7 días. [calendar/route.ts:151-162](src/app/api/flights/calendar/route.ts:151)

Lo que ves es una tarifa de otra fuente, con margen, de otro punto de venta. No puede coincidir con ITA.

### Causa 2 — El calendario nativo de ITA devuelve precios más altos y con huecos (documentado, sin resolver)

`PENDIENTES-CONFIG-Y-ITA-CALENDAR.md` §3 ya lo midió: la web de ITA usa un "programa en background" (`bgProgramResponse`) que nuestra llamada suelta no tiene. Resultado en EZE→MIA: web 622, búsqueda real por fecha 688–781, calendario nativo 838–977, con dos semanas de fechas vacías. **El código sigue prefiriendo el nativo** (`itamxDurationSweep` → nativo primero) y la decisión quedó "sin decidir". [itamxCalendar.ts:266-273](src/lib/flights/providers/itamxCalendar.ts:266)

### Causa 3 — Mezcla de precios no comparables en una misma grilla (verificado)

- Las celdas verificadas muestran el **precio vendible con margen**; las no verificadas, la **referencia sin margen**. El mapa de calor y el anillo de "mínimo" comparan ambos como si fueran lo mismo: las 8 mejores fechas (las verificadas) se ven más caras que sus vecinas estimadas. [DiscoveryGrid.tsx:108-124](src/components/DiscoveryGrid.tsx:108)
- El cartel "**Más barato**" elige la celda por precio vendible en USD pero **muestra el precio de referencia** de esa celda (`cheapest.price`), distinto del que figura en la celda. [discovery.ts:285-293](src/lib/flights/discovery.ts:285), [DiscoveryGrid.tsx:155](src/components/DiscoveryGrid.tsx:155)
- La moneda de la grilla se fuerza a `"USD"` aunque la celda esté en otra moneda.

### Causa 4 — Punto de venta: el ajuste del panel no tiene efecto (verificado)

`resolveSalesCity` da prioridad al mercado del pedido, y el mercado siempre viene (default `US` → `NYC`). El campo "Sales city de ITA" de `/configuracion` solo se usa si el mercado no está mapeado, o sea **nunca**. Si comparás contra la web con *Sales City: Buenos Aires* (como en tus capturas), el cotizador está consultando NYC. [pos.ts](src/lib/flights/pos.ts) (`resolveSalesCity`)

### Causa 5 — Pasajeros y escalas no viajan igual (verificado)

- El calendario de ITA manda **solo adultos**: niños e infantes se pierden (`CalendarRequest` y `CalendarNativeRequest` no tienen esos campos). La verificación con Ignav sí usa todos los pasajeros → celdas de una misma grilla con distinta cantidad de pasajeros. [main.py:70-101](services/itamx-sidecar/main.py:70), [itamxCalendar.ts:108-121](src/lib/flights/providers/itamxCalendar.ts:108)
- `maxStops` se envía como `maxLegsRelativeToMin` (escalas *extra* respecto del mínimo de la ruta), que no es "máximo de escalas". *Hipótesis a confirmar contra el request de la web.* [main.py:353](services/itamx-sidecar/main.py:353)
- El calendario viejo pide `page_size=1` con orden "default" y recién después ordena por precio: si el default de Matrix no es precio, se queda con una solución que no es la más barata. *Hipótesis a confirmar.* [main.py:271-283](services/itamx-sidecar/main.py:271)

### Causa 6 — Errores de etiquetado y de fecha (verificado)

- **Etiqueta de fuente equivocada:** solo `gflights` se rotula "referencia". Una grilla de ITA sola dice "itamx · reservable", y "itamx+ignav" dice "reservable" aunque la mayoría de las celdas sean estimadas. [DiscoveryGrid.tsx:37-45](src/components/DiscoveryGrid.tsx:37)
- **"Hoy" se calcula en UTC** en el server y en el copiloto (`todayUtc`, `todayIso`), y en hora local en el selector de fechas. En Argentina, de 21:00 a 24:00 el server ya está en "mañana": la fecha de hoy se descarta como pasada y la primera fila de la grilla desaparece. Lugares: [discovery.ts:141](src/lib/flights/discovery.ts:141), `matrixFanout.ts:28`, `gflightsMatrix.ts:24`, `liteApiMatrix.ts:31`, [useSearchController.ts:1205](src/app/useSearchController.ts:1205), `TripBrief.tsx:100`, `parseIntent.ts:237`.
- **Sin validación de rango:** la API acepta fechas pasadas y vuelta anterior a la ida en vuelos (hoteles sí lo valida). La grilla resultante queda en 0×N sin explicación.
- La aritmética de fechas (`shiftDate`, días de la semana) usa UTC de forma consistente: **ahí no hay corrimiento**.

### Mobile

No lo verifiqué en navegador. Por CSS, la grilla exige ~84 + 64×N + 64 px y depende del scroll horizontal de `.mx-scroll`; con 4 columnas de noches entra justo en 375 px, con más no. Queda como verificación del plan (tamaño táctil de celda, encabezado fijo al hacer scroll, tooltip que hoy depende de `title`/hover y no existe en táctil).

### Fix propuesto (orden)

1. **Decidir la fuente de verdad del calendario** (tu decisión, §9). Mi recomendación: ITA por **búsqueda real por fecha** (`/search`, no el summarizer) como referencia, en streaming, con el nativo solo como vista previa rotulada.
2. **Una sola base de comparación por grilla:** o todo sin margen (referencia) o todo vendible. Mostrar el otro número como dato secundario, nunca mezclado en el calor.
3. Arreglar el cartel "Más barato" para que muestre el mismo número que la celda.
4. Hacer que el POS del panel mande, y mostrar en la grilla con qué POS, moneda, pasajeros y escalas se consultó (para poder comparar contra la web con los mismos parámetros).
5. Propagar niños/infantes al sidecar; confirmar las dos hipótesis con los `probe_*.py` que ya existen.
6. "Hoy" en la zona de la agencia (`America/Argentina/Buenos_Aires`) desde un único helper; validar fechas en el schema.
7. Etiquetas de fuente por celda, derivadas de `bookable`, no de una lista fija.
8. Test de regresión: fixture con una respuesta real de ITA y aserción celda por celda.

---

## 5. Tarea 4 — Bot de hoteles

### Lo que ya existe

- `hotels/client.ts`: búsqueda en dos pasos (hoteles por ciudad → tarifas), margen aplicado, cache en memoria, modo mock.
- `/api/hotels`, formulario y `HotelResults`.
- `researchHotel.ts`: agrega **un** hotel (el más barato) a cada campeón del bot de vuelos y calcula el total vuelo + hotel.
- `quote/package.ts` e ítems de hotel en la cotización, con re-cotización.

### Lo que falta respecto de lo pedido

| Requisito | Estado |
|---|---|
| Búsqueda por destino | Parcial: pide nombre de ciudad **y** código de país a mano. No hay autocompletado ni búsqueda por zona. |
| Fechas | ✅ |
| Huéspedes | Parcial: solo adultos, en una sola ocupación. Sin niños ni edades. |
| Habitaciones | ❌ `occupancies: [{ adults }]` fijo. |
| Filtro por precio | ❌ |
| Filtro por estrellas | ❌ (el dato llega, no se filtra) |
| Filtro por régimen | ❌ No se parsea `boardType` ni la política de cancelación. |
| Comparación de opciones | ❌ Lista simple; se queda con la tarifa más barata por hotel y descarta el resto. |
| Integración al copiloto | ❌ Ninguna acción ni propuesta de hotel. |

Además: tope fijo de 25 hoteles, sin breaker/métricas/reintentos, sin cache persistente, y `HotelRate` no guarda fechas, régimen, reembolsable, foto, puntaje ni ubicación.

### Diseño propuesto (reutilizando el patrón del bot de vuelos)

- **Contrato:** `HotelProvider { id, capabilities, search(params, signal), details?, prebook? }` y `HotelSearchParams` con `occupancies[]` (adultos + edades de niños por habitación) y `filters { priceMaxUsd, starsMin, boardTypes[], refundableOnly }`.
- **Tipos:** ampliar `HotelRate` con `boardType`, `refundable`, `cancellationDeadline`, `perNightUsd`, `rating`, `address/geo`, `thumbnail`, y conservar **todas** las tarifas por hotel (no solo la más barata).
- **Reutilizar, no duplicar:** `httpJson`, `cachedPersistent`, breaker/métricas, `researchBudget`, `researchPool` (generalizado a un candidato genérico), scoring (`scoring/engine` ya tiene peso `hotel`), y el mismo SSE de pasos que `ResearchRunner`.
- **Estrategias del bot de hoteles** (análogas a las de vuelos): base → ampliar zona → relajar estrellas → cambiar régimen → fechas ±1.
- **Destino:** resolver con los endpoints de lugares de LiteAPI (hay conector MCP de LiteAPI disponible para explorar la forma de las respuestas antes de codear).
- **Copiloto:** acciones `search_hotels` y `compare_hotels`; al elegir un vuelo, proponer hotel con las fechas y pasajeros ya reconciliados.
- **Riesgo:** el parseo de régimen y cancelación hay que validarlo contra respuestas reales de LiteAPI antes de fijar tipos.

---

## 6. Tarea 5 — Copiloto y bot de vuelos

### 6.1 Diagnóstico

- 5 endpoints de IA de un solo turno; el ruteo lo decide un regex en el cliente.
- El modelo solo devuelve **texto**; la única estructura es `action: "deploy_bot"` en `grid-chat`.
- `ProposalAction` tiene 3 variantes (`search_intent`, `deploy_bot`, `compare_structures`).
- Multi-ciudad se detecta y se registra como "no servido" (spike F9), no se resuelve.

### 6.2 Capacidades nuevas propuestas (por valor para la venta)

1. **Paquete vuelo + hotel conversacional**: "armame Opción A con el más barato directo y un 4★ con desayuno".
2. **Memoria de conversación y referencias** ("el segundo", "esa pero saliendo el viernes").
3. **Fechas flexibles explicadas**: "si salís el martes ahorrás US$ 140".
4. **Multidestino / open-jaw** (LiteAPI ya declara `multi-city`).
5. **Comparador lado a lado** de 2–3 opciones con diferencias resaltadas.
6. **Verificación antes de enviar**: re-cotiza todos los ítems y avisa qué cambió.
7. **Preguntas de aclaración con botones** (hoy son texto).
8. **Tope de gasto visible** por cotización.
9. **Mensaje para el cliente** (texto de WhatsApp/mail a partir de la opción armada).

### 6.3 Formato para UI generada por la IA

**Recomendación: tool calls → bloques tipados validados con Zod → registro de componentes React.** La IA nunca escribe HTML ni números propios: elige un bloque y referencia datos por **id**; el server completa los valores desde el resultado real.

```ts
// Lo que devuelve el endpoint único /api/copilot
type CopilotTurn = { text?: string; blocks: UIBlock[]; proposals: Proposal[] };

type UIBlock =
  | { type: "flight_cards";  offerIds: string[]; highlightId?: string }
  | { type: "hotel_cards";   rateIds: string[] }
  | { type: "comparison";    kind: "flight" | "hotel" | "package"; ids: string[]; criteria: string[] }
  | { type: "date_picker";   cells: { departureDate: string; nights: number }[] }
  | { type: "choice";        question: string; options: { label: string; action: CopilotAction }[] }
  | { type: "actions";       buttons: { label: string; action: CopilotAction; cost?: string }[] };
```

- **Validación en dos capas:** (1) `zod.safeParse` de cada bloque; (2) resolución de ids contra los resultados en memoria — un id inexistente invalida el bloque.
- **Fallback:** bloque inválido → se descarta y se muestra `text`; si tampoco hay texto, respuesta por plantilla (el mecanismo de `factsheet` actual). Cada componente va dentro de un *error boundary* que degrada a texto.
- **Persistencia:** nueva entrada `{ type: "blocks" }` en el hilo, saneada en `sanitizeThread` igual que las propuestas (lo pendiente vence al recargar).
- **Acciones:** los botones emiten un `CopilotAction` que pasa por la **misma** política de autonomía y tope de gasto.
- **Modelo:** hay que confirmar que el modelo de OpenRouter en uso soporta tool calling de forma estable; si no, se usa salida JSON con el mismo schema. Punto a validar con una prueba corta antes de comprometer el diseño.

---

## 7. Tarea 6 — Capa de abstracción de providers (solo diseño)

**Problema de hoy:** sumar un provider implica tocar `registry.ts`, `config.ts`, `errors.ts`, las rutas de calendario/grilla (que importan hojas concretas y llaman a cada una distinto), el formulario y el panel.

**Propuesta:**

```ts
interface ProviderModule<TConfig> {
  id: string;
  label: string;
  kind: "flight" | "hotel";
  bookable: boolean;
  config: z.ZodType<TConfig>;          // valida env al arrancar, con mensaje claro
  capabilities: Capabilities;          // lo efectivo, no lo teórico
  ops: {
    search(p, ctx): Promise<Result[]>;
    priceCalendar?(p, range, ctx): Promise<CalendarRow[]>;
    durationGrid?(p, axes, ctx): Promise<DurationRow[]>;   // mes × noches
    verify?(offer, ctx): Promise<VerifyOutcome>;
    bookingLinks?(ref, ctx): Promise<BookingOption[]>;
  };
  mock?: Partial<ProviderModule<TConfig>["ops"]>;
  mapError?(e: ApiError): FriendlyError;
}
// ctx = { signal, requestId, log, http, cache, now }
```

- **Un archivo por provider** que exporta su módulo; el registro los descubre desde un índice. Agregar uno = crear el archivo + sumar su id a la configuración.
- **Middlewares compartidos** aplicados por el registro, en orden: anotación (idempotente) → cache + dedupe → breaker + métricas → timeout con cancelación → log.
- **Las rutas dejan de conocer providers**: piden `providersWith("durationGrid")` y llaman `ops.durationGrid`. Desaparecen los `if (id === "gflights")` y los imports de hojas.
- **Suite de contrato**: un mismo set de tests que todo provider debe pasar (forma del resultado, monedas, fechas locales, error tipado, respeto del `signal`) corrido contra sus fixtures.
- **Migración incremental**: adaptador que envuelve los `FlightProvider` actuales; se migran de a uno (Skiplagged primero, que ya usa el kit).
- Lo mismo sirve para hoteles (`kind: "hotel"`), que hoy está fuera del registro.

---

## 8. Features nuevos propuestos

| # | Feature | Por qué | Apoyo existente |
|---|---|---|---|
| 1 | **Envío al cliente** (PDF / link público de solo lectura) | Es el cierre del flujo y hoy no existe. *En memoria figura "export a PDF: no desarrollar aún" — confirmar si sigue vigente.* | `ClientDocument.tsx`, modo cliente |
| 2 | **Alertas de precio** sobre cotizaciones guardadas | Reabre ventas: "bajó US$ 80 la opción A" | `price-history`, `verify`, tareas programadas |
| 3 | **Vencimiento de cotización** con re-cotización en un clic | Evita vender un precio viejo | `reprice.ts`, `pricedAt` |
| 4 | **Ficha de cliente** e historial | Hoy solo hay `clientName` | store de cotizaciones |
| 5 | **Panel de salud y gasto** de providers | Sabés qué falla y cuánto gastás | métricas + `costPerCallUsd` |
| 6 | **Comparador contra ITA en un clic** ("abrir esta búsqueda en Matrix" con los mismos parámetros) | Resuelve la desconfianza del calendario sin depender de igualar la web | `pos.ts` |
| 7 | **Extras** (traslados, asistencia, excursiones) desde catálogo | Hoy se cargan a mano; LiteAPI expone tours | `addManual` |
| 8 | **Base de datos** (SQLite/Postgres) | Requisito para multiusuario y deploy | interfaz `QuoteStore` ya abstraída |

---

## 9. Orden sugerido para el plan y riesgos

| Fase | Contenido | Riesgo | Depende de |
|---|---|---|---|
| **0. Red de seguridad** | ESLint; logger; `signal` en el contrato; test de regresión del calendario | Bajo | — |
| **1. Calendario** | Causas 1, 3, 4, 5, 6 de §4 | Medio (cambia números visibles) | Tu decisión sobre la fuente |
| **2. Providers** | `httpJson` en todos, errores con `providerId`, dedupe y vacíos, P4, P6 | Medio (toca la fuente vendible: hacerlo provider por provider con fixtures) | Fase 0 |
| **3. Copiloto base** | A1, A2, A3; partir el controlador; tope de gasto | Medio-alto (archivo más activo) | Fase 0 |
| **4. Hoteles** | Tipos, ocupaciones, filtros, comparación, bot | Medio (validar forma real de LiteAPI) | Fases 2 y 3 |
| **5. UI estructurada + tools** | Endpoint único, bloques, memoria | Alto (validar tool calling del modelo) | Fases 3 y 4 |
| **6. Abstracción de providers** | §7 | Solo diseño en esta etapa | Fase 2 |
| **Antes de cualquier deploy** | S1 (autenticación), escrituras atómicas, base de datos | — | — |

---

## 10. Decisiones que necesito de vos

1. **Fuente del calendario:** ¿querés que coincida con la web de ITA (referencia, sin margen) o que muestre el precio vendible? De eso depende todo §4. Y: ¿con qué *Sales City* comparás en la web?
2. **ITA apagado:** ¿es intencional (por lentitud) o quedó así de una sesión de desarrollo?
3. **`IGNAV_ENV=sandbox`:** ¿los precios que ves son reales o de prueba?
4. **Síntoma de providers:** ¿qué provider te falla y cómo se ve? (el brief quedó con el ejemplo sin completar).
5. **Hoteles:** ¿LiteAPI como única fuente por ahora? ¿Necesitás reserva real (prebook/book) o solo cotización?
6. **Capacidades del copiloto:** de la lista de §6.2, ¿cuáles tres primero?
7. **Deploy:** ¿sigue siendo de uso local en una sola máquina, o hay fecha para subirlo? Cambia la urgencia de S1 y de la base de datos.

---

## 11. Lo que no verifiqué

- Comportamiento en navegador (desktop y mobile): la auditoría es de código y tests.
- Llamadas reales a providers: no gasté búsquedas. Las diferencias numéricas contra ITA vienen de las mediciones ya documentadas en el repo, no de una corrida de hoy.
- Las dos hipótesis de §4 causa 5 (`maxLegsRelativeToMin` y `page_size=1`).
- El origen de las cotizaciones duplicadas en `.quotes/`.
- Soporte de tool calling del modelo configurado en OpenRouter.
- Contenido de `.env.local` más allá de los flags no sensibles (no leí claves).
