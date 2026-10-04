# Plan maestro de implementación — Cotizador Travel One

## Contexto

El Cotizador ya tiene casi todas las piezas (búsqueda, grilla salida×noches, bot de research, scoring determinista, hoteles LiteAPI, cotización A/B/C, copiloto, MCP con 10 tools), pero están sueltas: el copiloto rutea por regex a endpoints de un turno, los precios de referencia y los vendibles se mezclan, hoteles está a medias, y la base técnica (providers, cache, cancelación, auth) no aguanta un deploy.

Este plan convierte eso en un producto donde **la IA decide qué hacer y los motores deterministas deciden qué existe y cuánto cuesta**. Base: repo en `master@ae42399` (tsc limpio, 837 tests), `AUDITORIA-GENERAL-2026-10-04.md` y las decisiones previas del proyecto.

**Decisiones tomadas (2026-10-04):**
- Fuente de exploración de fechas: **configurable** en `/configuracion` entre Skiplagged+Travelpayouts, ITA por búsqueda real e Ignav neto.
- **Deploy pronto, uso interno** → autenticación y base de datos van al principio.
- IA: **OpenRouter con modelo configurable**; prueba de tool calling antes de construir el agente.
- Hoteles: **cotizar y verificar**, sin emitir reservas.

**Nota:** el pedido llegó cortado en el punto 13 ("What if?… ¿Y si hacemos"). Cubro "What if" en la Fase 7; si había puntos 14+, hay que sumarlos.

---

## Principios que rigen todas las fases

1. **Un precio siempre declara su estado.** `reference` (exploración) → `candidate` (elegido, sin verificar) → `sellable` (verificado, con `verifiedAt`) → `stale`. Se unifica sobre lo que ya existe (`PriceStatus` en `quote/v2/types.ts`, `provenance.kind/confidence`). Nunca se comparan estados distintos en un mismo ranking o mapa de calor.
2. **La IA nunca escribe un número.** Referencia ids; el server completa valores. Se reutiliza la guarda de `ai/factsheet.ts` (`allowedNumbers`, `validateNumbers`).
3. **Todo lo que gasta pasa por un presupuesto** por cotización y por la política de autonomía (`copilot/autonomy.ts`).
4. **Reutilizar antes que crear.** Cada fase lista lo que ya existe.
5. **Forma de trabajo:** plan corto por fase → OK → commits chicos → `tsc` + lint + tests en cada commit. Modo mock siempre funcionando. Cambios riesgosos detrás de flag.

---

## Evaluación de la propuesta de producto

| Propuesta | Veredicto | Cómo |
|---|---|---|
| Copiloto agente/orquestador | **Sí, es el eje** — pero al final (F7): necesita tools sanas debajo | Loop de tools en el server; las 10 tools del MCP son el punto de partida |
| Motor paquete vuelo+hotel | **Sí** (F6) | `quote/package.ts` ya combina 1+1; falta combinar N×M y rankear |
| Motor fecha/duración flexible | **Ya existe** (`runMonthDiscovery`, grilla salida×noches) | F3 lo arregla y lo deja como único motor; no se construye otro |
| Comparador inteligente | **Sí** (F6) | `scoring/engine.ts` ya da vistas nombradas; faltan criterios de hotel y equipaje/horario como datos visibles |
| Verify / reprice | **Ya existe a medias** (`flights/verify.ts`, `quote/v2/reprice.ts`) | F3 lo vuelve estado de primera clase; F5 suma hoteles |
| Motor de estrategias | **Ya existe** (`quote/strategies/`: baseline, pos-sweep, widen-dates, alt-airports, relax-filters, multi-market) | F8 agrega one-way combo al ladder, open-jaw y multidestino |
| Opciones A/B/C | **Modelo listo** (`QuoteOption`); falta el generador | F6 |
| Modo vendedor | **Sí, acotado** | Perfiles Económica / Recomendada / Premium = pesos + restricciones, visibles y editables |
| Optimización de margen | **Sí, pero transparente** | "Margen objetivo" como restricción + vista "mejor margen". Nada de caja negra |
| "Probabilidad de conversión" | **Posponer** | No hay datos de ventas para estimarla. Primero registrar qué opción se envía y cuál se vende (F9) |
| Hidden city | **Se mantiene apagado** | Decisión de negocio ya tomada; queda solo como detección informativa detrás de flag |
| Multidestino / open-jaw | **Sí, después del agente** (F8) | Requiere spike: qué provider vendible lo soporta |
| What if? | **Sí** (F7) | Se responde con la grilla ya explorada cuando alcanza; solo gasta si hace falta |

---

## Fases

Orden: primero lo que hace confiable el dato y seguro el deploy; después producto; el agente arriba de todo.

### Fase 0 — Cimientos (1 semana)

**Por qué:** hoy no hay lint, casi no hay logs, la cancelación no llega a los providers y "hoy" se calcula en UTC. Todo lo demás se apoya acá.

**Qué se construye**
- ESLint (flat config, plugin de Next, `react-hooks`) + script `lint` no interactivo.
- `src/lib/log.ts`: logger JSON por línea (`requestId`, `provider`, `op`, `status`, `ms`), nivel por env, sin secretos.
- `requestId` generado en cada route handler y propagado.
- `signal?: AbortSignal` en `FlightProvider.search` y en los pipelines (`aggregate.ts`, `monthDiscovery.ts`, `runResearch.ts`); los streams escuchan `req.signal`.
- `src/lib/dates.ts`: `todayInAgencyTz()` (America/Argentina/Buenos_Aires) y reemplazo de los 7 usos de `toISOString().slice(0,10)` como "hoy".
- Validación de fechas en `flights/request.ts` (no pasadas, vuelta > ida).
- Escritura atómica (tmp + rename) en `quote/store.ts` y `settings.ts`.

**Pruebas:** tests de `dates.ts` con reloj fijo a las 22:00 ART; test de que abortar un stream detiene las búsquedas pendientes.
**Hecho cuando:** `npm run lint` corre sin prompt y pasa; cancelar una grilla en curso deja de emitir llamadas en el log.

### Fase 1 — Listo para deploy: autenticación y base de datos (1–1,5 semanas)

**Por qué:** decisión de deploy pronto. La API está abierta y todo persiste en archivos locales.

**Qué se construye**
- Login de agencia (usuario/clave por env, cookie de sesión firmada, `httpOnly`). `middleware.ts` protege **páginas y API**; `x-api-key` queda solo para el MCP. Comparación en tiempo constante.
- Base de datos **SQLite** (archivo en volumen, vía Drizzle) para: cotizaciones, settings, histórico de precios, métricas de providers y de research, pedidos no servidos. Postgres queda como cambio de driver si se pasa a multiusuario.
- `QuoteStore` ya es una interfaz (`quote/store.ts`): se agrega `createSqlQuoteStore` y un script de importación desde `.quotes/`.
- `priceHistory.ts` → tabla indexada por ruta; se va el `readFileSync` de 15 MB.
- Receta de deploy: una VM con Next + los dos sidecars (`scripts/dev-all.mjs` como base), variables de entorno documentadas.

**Dónde:** `src/middleware.ts`, `src/lib/auth/*` (nuevo), `src/lib/db/*` (nuevo), `src/lib/quote/store.ts`, `src/lib/settings.ts`, `src/lib/flights/priceHistory.ts`, `src/lib/quote/researchMetrics.ts`, `src/lib/ai/unservedStore.ts`, `mcp-server/index.mjs`.
**Pruebas:** ampliar `middleware.test.ts` (sin cookie → redirige/401; con cookie → pasa; MCP con key → pasa); tests del store SQL con los mismos casos de `store.test.ts`.
**Hecho cuando:** la app funciona entera con login activo, el MCP sigue operando, y las cotizaciones existentes se ven tras importar.
**Riesgo:** la importación de datos — se hace con copia de respaldo y es repetible.

### Fase 2 — Runtime de providers (1,5 semanas)

**Por qué:** Ignav (única fuente vendible) no tiene timeout ni reintentos; hay 11 copias del mismo fetch; los vacíos se cachean; no hay dedupe.

**Qué se construye**
- Contrato `ProviderModule` (diseño de §7 de la auditoría) con `ops` opcionales: `search`, `priceCalendar`, `durationGrid`, `verify`, `bookingLinks`. Adaptador para los providers actuales: migración de a uno.
- Todos los providers sobre `providers/kit/httpJson.ts` (ya tiene timeout, `Retry-After`, errores tipados); se le suma backoff con jitter para 5xx/red. Orden: **Ignav primero**, luego LiteAPI, Travelpayouts, sidecars.
- Cadena de middlewares aplicada por el registro: anotación **idempotente** → cache + dedupe en vuelo → breaker/métricas → timeout con cancelación → log.
- Cache: TTL corto para vacíos, LRU con tope, barrido del disco al arrancar.
- `ApiError` con `providerId` y `retryable`; un solo `mapProviderError`. Se van los `mapIgnavError` genéricos.
- `/api/flights` solo acepta providers habilitados; el formulario toma sus defaults de `/api/flights/providers`.
- Una sola `normalizeLeg/normalizeSegment` (`kit/normalize.ts`); se borran las copias de `client.ts` e `itamx.ts`.
- Suite de contrato: mismos tests para todo provider contra sus fixtures.
- Panel de salud en `/configuracion`: estado, latencia, último error real, gasto estimado (`costPerCallUsd`).

**Dónde:** `src/lib/flights/providers/*`, `providers/kit/*`, `registry.ts`, `annotate.ts`, `aggregate.ts`, `dateSources.ts`, `cache.ts`, `persistentCache.ts`, `errors.ts`, `src/app/api/flights/route.ts`, `src/app/configuracion/page.tsx`.
**Pruebas:** suite de contrato; tests de dedupe (dos llamadas simultáneas = un fetch), de vacío con TTL corto, de timeout que aborta el fetch.
**Hecho cuando:** ningún provider usa `fetch` directo; el histórico deja de duplicar observaciones; el panel muestra el último error de cada fuente.
**Riesgo:** tocar Ignav. Mitigación: fixtures de respuestas reales + comparación antes/después con el endpoint de test de providers.

### Fase 3 — Precio honesto y motor único de fechas (1,5–2 semanas)

**Por qué:** es el síntoma que más duele ("precios errados vs ITA") y la base conceptual del resto: referencia ≠ vendible.

**Qué se construye**
- **Estado de precio** unificado (principio 1) en `FlightResult.provenance`, `DiscoveryCell` y `QuoteItem`. Se retiran de a poco los campos espejo `@deprecated`.
- **Fuente de exploración configurable** en `/configuracion`: `skiplagged` · `travelpayouts` · `itamx` (búsqueda real por fecha, no el summarizer) · `ignav-net` (neto, sin margen), con orden de preferencia. Cada una es una `op` `durationGrid`/`priceCalendar` de su provider:
  - Skiplagged: conectar `skiplaggedCalendar.ts` (ya escrito y testeado, hoy sin uso).
  - ITA: el nativo queda solo como vista previa rotulada.
- **Un solo motor**: `runMonthDiscovery` deja de conocer providers por nombre y pide `providersWith("durationGrid")`. Los modos "afinar" y "matriz" pasan a ser presets del mismo motor.
- **Grilla con una sola base**: el calor y el mínimo usan solo referencia; las celdas verificadas muestran el vendible como dato aparte. "Más barato" muestra el mismo número que la celda.
- **POS**: el valor del panel manda; cada grilla muestra con qué POS, moneda, pasajeros y escalas se consultó, más un link "abrir en ITA Matrix con estos parámetros".
- **Pasajeros**: niños e infantes viajan a todas las fuentes de calendario (incluye `services/itamx-sidecar/main.py`).
- Etiquetas de fuente por celda derivadas de `bookable`.
- Confirmar con los `probe_*.py` existentes las dos hipótesis abiertas (`maxLegsRelativeToMin`, `page_size=1`).
- Revisión mobile de la grilla (celda táctil, encabezado fijo, detalle sin hover).

**Dónde:** `flights/discovery.ts`, `monthDiscovery.ts`, `provenance.ts`, `pos.ts`, `providers/itamxCalendar.ts`, `providers/skiplaggedCalendar.ts`, `api/flights/{discovery,calendar,matrix}/route.ts`, `components/DiscoveryGrid.tsx`, `FlightCalendar.tsx`, `settings.ts`, `services/itamx-sidecar/main.py`.
**Reutiliza:** `applyVerification`, `verifyTopK`, `topKDepartureNights`, `markGridOpportunities`, `ui/heat.ts`.
**Pruebas:** fixture de respuesta real por fuente con aserción celda por celda; test de que una grilla nunca mezcla estados en el mínimo; test de POS del panel.
**Hecho cuando:** para una ruta de prueba, la grilla con fuente ITA y los mismos parámetros coincide con una búsqueda real de ITA por fecha, y la UI dice de dónde sale cada número.

### Fase 4 — Controlador partido e higiene del copiloto (1 semana)

**Por qué:** `useSearchController.ts` (1609 líneas) es el archivo más cambiado y donde va a vivir el agente. Partirlo antes baja el riesgo de F5–F7.

**Qué se construye**
- Hooks por dominio sin cambio de comportamiento: `useFlightSearch`, `useDateExploration`, `useResearch`, `useHotelSearch`, `useQuoteBuilder`, `useOfferInsights`, `useCopilot`.
- **Presupuesto por cotización**: generalizar `quote/researchBudget.ts` a un `SpendBudget` persistido en la sesión, con contador visible y tope configurable por nivel de autonomía.
- El re-run del bot por ajustes de chat pasa por `proposeOrRun` (respeta Manual).
- Cola serial de operaciones del copiloto en lugar de `copilotBusy`; fase del orbe derivada de la operación activa.
- Arreglos menores: nota falsa "Sin vuelos", etiqueta `source` de la pista, comentarios obsoletos.

**Dónde:** `src/app/useSearchController.ts` → `src/app/controller/*`, `src/lib/copilot/*`, `src/lib/quote/researchBudget.ts`.
**Pruebas:** los tests existentes deben seguir verdes sin tocarlos; tests nuevos del `SpendBudget` y de la cola.
**Hecho cuando:** ningún hook supera ~350 líneas y en Manual nada pago corre sin "Aplicar".

### Fase 5 — Hoteles v2 (2 semanas)

**Qué se construye**
- `HotelSearchParams` con `occupancies[]` (adultos + edades de niños por habitación) y `filters` (precio máx., estrellas mín., régimen, solo reembolsable).
- `HotelRate` ampliado: régimen, reembolsable, fecha límite de cancelación, precio por noche, puntaje, ubicación, foto; **todas las tarifas por hotel**, no solo la más barata.
- LiteAPI hoteles como `ProviderModule` de tipo `hotel` (hereda breaker, cache, logs de F2).
- Resolución de destino por lugar/zona (endpoints de lugares de LiteAPI) en vez de ciudad + país a mano.
- **Verificación de tarifa** con prebook como re-precio (sin reservar) → estado `sellable`.
- UI: filtros, comparación lado a lado, detalle de tarifas.
- Estrategias de hotel con el mismo patrón que vuelos: base → ampliar zona → relajar estrellas → cambiar régimen.
- Criterios de hotel en el scoring: categoría, puntaje, ubicación, cancelación.

**Dónde:** `src/lib/hotels/*`, `src/app/api/hotels/*`, `components/HotelResults.tsx`, `lib/scoring/{types,engine,adapt}.ts`, `quote/v2/{items,reprice}.ts`, `quote/researchHotel.ts`.
**Reutiliza:** `httpJson`, `cachedPersistent`, `strategies/types.ts`, `scoring/engine.ts`, `hotelRepriceBody`/`matchHotel`.
**Antes de codear:** explorar la forma real de las respuestas de LiteAPI (hay conector MCP de LiteAPI disponible) para fijar los tipos de régimen y cancelación.
**Pruebas:** parser contra fixtures reales; filtros; ocupación con niños; verificación con cambio de precio.
**Hecho cuando:** se puede buscar 2 habitaciones con niños, filtrar por régimen y estrellas, comparar 3 hoteles y verificar la tarifa elegida.

### Fase 6 — Motor de paquetes, comparador y opciones A/B/C (2 semanas)

**Qué se construye**
- `quote/packageEngine.ts`: combina top-N vuelos × top-M hoteles (acotado), reconcilia fechas y pasajeros, y rankea. Puro y determinista. Extiende `buildPackage` de `quote/package.ts`.
- Vistas nombradas de paquete: mejor precio total, mejor relación precio/calidad, mejor hotel, mejor vuelo, mejor margen.
- **Perfiles comerciales** Económica / Recomendada / Premium = conjuntos de pesos + restricciones, editables en `/configuracion`.
- **Generador A/B/C**: de un ranking a tres `QuoteOption` reales con sus ítems, cada una con el motivo ("menor precio", "mejor relación", "mejores horarios + mejor hotel").
- **Margen objetivo** como restricción y como vista; siempre con neto, venta y margen a la vista del vendedor.
- Comparador lado a lado genérico (vuelo, hotel, paquete) con diferencias resaltadas.
- "Verificar todo" antes de enviar: re-cotiza cada ítem y marca qué cambió.

**Dónde:** `src/lib/quote/packageEngine.ts` (nuevo), `quote/package.ts`, `scoring/*`, `quote/v2/{reducer,selectors,items}.ts`, `components/quote/*`, `components/ScoringPanel.tsx`.
**Reutiliza:** `score()` y `RankingResult`, `candidateFromFlight`, `optionTotals`, `repriceItems`.
**Pruebas:** combinatoria acotada; determinismo (misma entrada → mismo A/B/C); margen objetivo respetado; fechas no reconciliables descartadas.
**Hecho cuando:** con vuelos y hoteles en pantalla, un clic arma tres opciones distintas, explicadas y verificables.

### Fase 7 — Copiloto agente (2,5–3 semanas)

**Compuerta de entrada:** prueba de 1–2 días de tool calling con 2–3 modelos de OpenRouter sobre 15 pedidos reales (se usan los registrados en `unservedStore` y los tests de `parseIntent`). Se elige modelo por tasa de llamadas válidas. Si ninguno alcanza, plan B: salida JSON con el mismo schema.

**Qué se construye**
- **Registro único de tools** (`src/lib/agent/tools/*`): cada tool = nombre, schema Zod, costo estimado, efecto (`read` / `spend` / `mutate`) y ejecutor. Lo consumen el agente **y** el MCP (el MCP pasa a listar desde `GET /api/tools`), así no hay dos definiciones.
  Tools iniciales: `parse_intent`, `explore_dates`, `search_flights`, `search_hotels`, `build_packages`, `score_options`, `verify_price`, `compare_markets`, `compare_structures`, `price_context`, `run_research`, `build_options_abc`, `add_to_quote`, `what_if`.
- **Loop del agente** en `POST /api/copilot` (SSE): planifica → llama tools → observa → responde. Tope de pasos, `SpendBudget` de F4, cancelación de F0.
- **Política de autonomía en el server**: una tool `spend` por encima de lo que el nivel permite no se ejecuta: vuelve como propuesta con su costo.
- **Memoria**: últimos turnos del hilo + un resumen de estado armado de forma determinista (pedido, qué hay en pantalla, ids seleccionados).
- **UI estructurada**: bloques tipados (`flight_cards`, `hotel_cards`, `comparison`, `date_picker`, `choice`, `actions`) validados con Zod, con ids resueltos contra resultados reales; bloque inválido → texto; error boundary por componente. Nueva entrada `blocks` en `copilot/thread.ts`, saneada como las propuestas.
- **What if**: tool que responde desde la exploración ya hecha cuando alcanza y solo gasta si falta el dato.
- Se retiran `routeInput` por regex y los 5 endpoints de un turno (quedan como tools internas).

**Dónde:** `src/lib/agent/*` (nuevo), `src/app/api/copilot/route.ts` (nuevo), `src/app/api/tools/*` (nuevo), `lib/copilot/thread.ts`, `lib/ai/openrouter.ts`, `components/shell/CopilotPane.tsx`, `components/copilot/blocks/*` (nuevo), `mcp-server/index.mjs`.
**Reutiliza:** `parseIntent`, `planSearch`, `refineIntent`, `chooseNextMove`, `factsheet`, `policyFor`, todo el motor de F2–F6.
**Pruebas:** loop con LLM simulado (secuencias de tool calls); guarda de números; bloque con id inexistente cae a texto; presupuesto corta el loop; en Manual nada gasta. Set de evaluación de 15 pedidos como regresión.
**Hecho cuando:** el pedido de ejemplo ("2 adultos Buenos Aires–Miami, 10 al 20 de diciembre, máximo una escala, 7 u 8 noches, hotel bueno cerca de South Beach") produce tres opciones verificadas en la cotización, sin un solo número escrito por el modelo.
**Riesgo alto:** calidad del modelo. Mitigado por la compuerta y por mantener los flujos manuales funcionando.

### Fase 8 — Estrategias avanzadas (2 semanas, tras spike)

- One-way combo entre providers como estrategia del ladder (hoy es consulta manual: `quote/strategies/oneWayCombo.ts`).
- Aeropuertos alternativos por región con criterio de distancia (`flights/airportGeo.ts`).
- Open-jaw y multidestino: **spike primero** para ver qué provider vendible los soporta (LiteAPI vuelos declara `multi-city`; Ignav a confirmar). `ai/multiCity.ts` ya detecta estos pedidos.
- Multi-mercado dentro del agente con costo declarado.
- Hidden city: sigue apagado.

**Hecho cuando:** el agente propone estas estrategias solo cuando aplican, con su costo y sus riesgos (`tripStructure.risksOf`).

### Fase 9 — Propuesta comercial y aprendizaje (1,5 semanas)

- Documento para el cliente: PDF y link de solo lectura (`components/quote/ClientDocument.tsx` como base). *En memoria figuraba "PDF: no desarrollar aún"; se confirma al llegar.*
- Vencimiento de cotización + re-cotización en un clic; alertas de cambio de precio sobre cotizaciones guardadas.
- Registro de qué opción se envió y cuál se vendió → dato para, más adelante, estimar conversión.
- Mensaje para el cliente (WhatsApp/mail) generado desde la opción.

---

## Dependencias

```
F0 ─► F1 ─► (deploy posible)
F0 ─► F2 ─► F3 ─► F5 ─► F6 ─► F7 ─► F8
            F0 ─► F4 ────────────► F7
                              F6 ─► F9
```

F1 y F2 pueden ir en paralelo. F4 puede intercalarse con F3. Total estimado: **16–19 semanas** de trabajo enfocado.

---

## Verificación

**En cada commit:** `npx tsc --noEmit` · `npm run lint` · `npm test`.

**Por fase:**
- Modo mock completo (todas las `*_USE_MOCK=true`): recorrido en el navegador de la app con las herramientas de preview — pedido → grilla → vuelo → hotel → opciones → cotización.
- Proveedores reales: endpoint de test de providers y panel de salud; smoke manual con pocas búsquedas.
- Tools del agente: llamadas directas por el MCP del proyecto (`npm run mcp`) antes de conectarlas al loop.
- Calendario: comparación manual contra ITA Matrix con los mismos POS, moneda, pasajeros y escalas, en 2–3 rutas.
- Agente: set de evaluación de 15 pedidos, con conteo de pasos, gasto y opciones generadas.

**Criterio global de terminado:** el pedido de ejemplo de F7 funciona de punta a punta, desplegado, con login, y cada precio de la cotización final está en estado `sellable` con su `verifiedAt`.

---

## Pendiente de confirmar al llegar a cada fase

- F1: usuario único de agencia o un usuario por vendedor.
- F3: orden por defecto de las fuentes de exploración.
- F5: forma real de régimen y cancelación en LiteAPI.
- F7: modelo elegido tras la prueba.
- F8: resultado del spike de multidestino.
- F9: si el PDF sigue fuera de alcance.
- Puntos 14+ del pedido original, que llegó cortado.
