# AUDITORÍA PARTE 1 — Motor + Providers + MCP

**Fecha:** 2026-09-21
**Alcance:** código real del repo (`master-2`, 39 commits, ~33.6k líneas TS/TSX/PY, 77 archivos de test / 549 casos).
**Método:** lectura directa del código + dos auditorías independientes en paralelo (providers/motor y MCP/IA), contrastadas contra el código. Donde un agente y yo discrepamos, gana el código: está citado con archivo\:línea.

> **Nota de método.** No implementé nada. Todo lo que sigue es diagnóstico y plan. Cuando digo "existe" es porque leí la función; cuando digo "no existe" es porque el `grep` da cero.

---

## 1. EXECUTIVE SUMMARY

**La arquitectura está mucho mejor preparada de lo que esperaba para esta evolución — y el cuello de botella no es el motor, es el modelo de datos y la capa de reserva.**

Cinco conclusiones que condicionan todo el roadmap:

1. **El motor ya es un motor.** Hay registry con capabilities declarativas, anotación central (procedencia + USD), scoring determinista puro, presupuesto con tope duro, circuit-breaker, métricas por proveedor y caché de dos niveles. Esto no es un prototipo: es una base sobre la que se puede construir. El 70% de lo que la PARTE 2 necesita del motor ya está.

2. **Multi-region está cableado end-to-end pero es inutilizable hoy por 5 bloqueantes concretos.** `market` sí viaja desde la movida del director hasta el provider (`runResearch.ts:68` → `paramsFor` → `params.market`), existe `pos.ts` que traduce país→ciudad de venta, y la palanca `pos-sweep` ya está escrita en el ladder. Pero: **`FlightResult` no tiene campo `market`** — no se puede etiquetar de dónde vino un precio, así que comparar dos mercados produce dos listas indistinguibles. Ese es el bloqueante #1 y es barato de arreglar.

3. **El bloqueante estructural real es que no hay emisión propia.** Ignav no emite: devuelve *links a OTAs* (`client.ts:196-220`, `booking_options[].links[].url`). Esto reconfigura por completo el análisis de riesgo de multi-region, one-way combination y skiplagging: la agencia **no controla la emisión**, con lo cual el riesgo de una estrategia exótica no es "emitimos algo raro" sino "mandamos al cliente a una OTA y el precio no está". Es un riesgo distinto y, en general, menor — pero obliga a que toda estrategia nueva se verifique contra precio reservable antes de mostrarse.

4. **Multi-city / open-jaw no existen, y el tipo los impide.** `FlightSearchParams` es escalar (`origin`/`destination`/`departureDate`/`returnDate?`) y `FlightResult` es `outbound` + `inbound | null`. `grep -rni "multi-city|open-jaw"` → 0 resultados. Cualquier estrategia que necesite N tramos requiere refactor del tipo núcleo, que es la pieza más cara del roadmap. LiteAPI ya habla `legs[]` (`liteapi.ts:147-152`): es el único provider con la forma correcta.

5. **No hay autenticación en ninguna ruta de la API.** No hay `middleware.ts`; `/api/quote/research` dispara hasta 40 llamadas pagas a Ignav sin credencial. El MCP tampoco manda ninguna. Para una herramienta interna en `localhost` es tolerable; en el momento que esto se despliegue es una factura abierta. **Es el P0 real del proyecto**, por encima de cualquier feature.

**Veredicto:** sí, la arquitectura soporta la evolución. Pero hay que pagar tres deudas antes de construir estrategias encima (POS como dato de primera clase, fingerprint cross-provider, auth), o se rehace trabajo.

---

## 2. ESTADO ACTUAL DEL PROYECTO

### 2.1 Qué EXISTE y funciona

| Capacidad | Dónde | Calidad |
|---|---|---|
| Registry de providers con capabilities | `providers/registry.ts:16-23`, `types.ts:166-190` | **Buena** — contrato declarativo `priceCalendar / nativeMatrix / reservableSearch / bookingLinks` + `supportedNotEnabled` |
| Anotación central (procedencia + USD) | `annotate.ts:48-61`, aplicado en `registry.ts:87` | **Muy buena** — punto único, ningún provider sabe de esto |
| Normalización FX determinista | `pricing/fx.ts` | **Muy buena** — tabla manual, `stale` a 48h, nunca adivina una tasa |
| Scoring multi-criterio determinista | `scoring/engine.ts` | **Muy buena** — puro, desempate estable, 4 rankings nombrados |
| Presupuesto con tope duro | `researchBudget.ts` | **Muy buena** — mide llamadas por proveedor + wall-clock, no "movidas" |
| Circuit-breaker + métricas | `metrics.ts` | **Buena, con un bug** (ver 2.3) |
| Caché 2 niveles (memoria + disco) | `cache.ts`, `persistentCache.ts` | **Aceptable** — sin eviction (leak lento) |
| Discovery salida×noches | `discovery.ts` | **Muy buena** — el átomo correcto del negocio, con `CellState` que distingue "sin vuelos" de "no calculado" |
| POS (país → ciudad de venta) | `flights/pos.ts` | **Parcial** — 13 países, falla en silencio |
| Markup por dominio | `pricing/markup.ts` | **Buena** — puro, override por ítem/opción |
| MCP con 6 tools | `mcp-server/index.mjs` | **Parcial** — sin auth, sin POS, README desactualizado |
| Quote builder v2 (opciones A/B/C) | `quote/v2/*` | **Muy buena** — neto guardado, venta derivada, nunca se persiste precio de venta |

### 2.2 Qué está PARCIAL

- **POS / multi-region** — el camino existe, el dato no se propaga al resultado. Ver §5.1.
- **`pos-sweep`** — palanca escrita (`researchDirector.ts:221-226`) pero `off` por defecto, pendiente de "spike". Está bien que esté off: hoy no serviría.
- **LiteAPI como 2ª fuente reservable** — implementada, pero `bookingLinks: false` y matriz nativa en `supportedNotEnabled` (falta add-on de cuenta).
- **Round-trip en fuentes de referencia** — `searchapi.ts:127` y `apify.ts:179` devuelven **`inbound: null` siempre**, incluso en round-trip. El `price` es el total ida+vuelta pero la UI solo ve la ida. Esto es un bug de correctitud, no una limitación.
- **Travelpayouts** — funciona pero está fuera del registry (no es `FlightProvider`, se gatea por string en `calendar/route.ts:148`) **y descarta `market`** (`travelpayouts.ts:83-90`): sus precios no son comparables con el resto.

### 2.3 Limitaciones principales (con evidencia)

1. **`FlightResult` no registra el mercado de obtención.** `types.ts:75-141` tiene `fetchedAt`, `confidence`, `fxRate`, `currencyNormalizedFrom`… y **ningún `market`/`pos`**. Bloqueante duro de multi-region.

2. **Ignav no separa mercado de moneda.** `config.ts:282-284` lo documenta: *"Ignav no acepta parámetro de moneda: la moneda la determina el market"*. Pedir `market=AR, currency=USD` es contradictorio y **nada lo valida** (`request.ts:74-79` acepta cualquier combinación).

3. **`resolveSalesCity` falla en silencio y el override pisa el request.** `pos.ts:18-32` mapea 13 países; fuera de esa lista → `undefined` → ITA usa su default sin avisar. Peor: `pos.ts:48-55` da prioridad al override manual del panel, así que **si `ITAMX_SALES_CITY` tiene valor, comparar AR vs US devuelve el mismo POS dos veces**. Cualquier A/B de mercados da un falso negativo.

4. **No hay fingerprint cross-provider.** `itinerarySignature` (`multiSearch.ts:62-70`) **incluye `${r.provider}::` a propósito**. Es correcto para no fusionar reservable con referencia, pero significa que **no se puede afirmar "el AA915 de Ignav es el mismo que el de ITA"**. Toda estrategia comparativa (multi-region, one-way combo) necesita esta identidad y hoy no existe. Y si se quitara el prefijo no alcanzaría: `flightNumber` se normaliza distinto por provider y `departsAt` tiene formatos divergentes.

5. **Sin auth en ninguna ruta.** Verificado: no hay `middleware.ts`, no hay `Authorization` en `src/app/api/**`.

6. **`empty` cuenta como sano en el circuit-breaker.** `metrics.ts:23-25`: `isHealthyStatus` incluye `"empty"`. Un `gflights` permanentemente bloqueado por el muro anti-bot devuelve `[]` para siempre y **jamás abre su circuito** — se le sigue pegando. Es exactamente el escenario que motivó el híbrido.

7. **Sin límite de concurrencia.** `Promise.allSettled` en 6 lugares sin pool. Los topes son de cantidad total (`DEFAULT_COMBO_CAP = 60`), no de paralelismo: 60 requests simultáneos a Ignav.

8. **`withTimeout` no aborta el fetch.** `aggregate.ts:41-55` rechaza la promesa pero el request sigue vivo — **y si es Ignav, se paga igual**.

9. **Sin retry/backoff.** Se detecta 429 en 4 providers pero no se respeta `Retry-After`.

10. **Caché sin eviction.** `cache.ts:16` es un `Map` global; `cacheGet` solo borra la key vencida que se consulta. Una key escrita y nunca releída queda en memoria para siempre.

---

## 3. AUDITORÍA — PROVIDERS

### 3.1 Arquitectura de registro: ¿cuán fácil es agregar un provider?

**Respuesta: más difícil de lo que el registry sugiere.** Hay un registry central bueno, pero conviven **tres registries paralelos hardcodeados por string** fuera de él:

| Registry | Dónde | Gate |
|---|---|---|
| Principal (búsqueda) | `registry.ts:16-23` | mapa `ALL` |
| Matriz nativa | `discovery/route.ts:79-82` | `const NATIVE_MATRIX = { liteapi, gflights }` |
| Sweep de mes | `monthDiscovery.ts:161,172` | `providers.some(p => p.id === "gflights")` |
| Calendario | `calendar/route.ts` | imports uno a uno + `travelpayouts` por string (`:148`) |

Agregar un provider que aporte búsqueda **y** matriz **y** calendario toca **5-6 archivos**. El contrato de `capabilities` existe y es bueno, pero se usa para *describir* y no siempre para *rutear*: el comentario de `monthDiscovery.ts` dice "el QUÉ lo dice capabilities" mientras el código hace `if (p.id === "itamx")`.

**Esto es deuda contenida, no crítica** — pero crece linealmente con cada provider nuevo. Si el plan es "expandir la cantidad de providers", **hay que cerrar esto primero** o cada provider cuesta 6 archivos en vez de 1.

### 3.2 Propagación de `market` y `currency` — provider por provider

| Provider | `market` | `currency` | Evidencia |
|---|---|---|---|
| **ignav** | ✅ real | ❌ **imposible por diseño** | `client.ts:145`; `config.ts:282-284` |
| **liteapi** | ✅ real (`country`) | ✅ real | `liteapi.ts:158-159` |
| **itamx** | ⚠️ **traducido, lossy** | ✅ | `itamx.ts:150` → `resolveSalesCity()`; sidecar solo recibe `salesCity` |
| **gflights** | ✅ real (`country`) | ✅ | `gflights.ts:154-155` |
| **searchapi** | ⚠️ parcial (`gl`) | ✅ | `searchapi.ts:176-177` — `hl` hardcodeado a `"en"` |
| **apify** | ✅ pasa | ⚠️ | `apify.ts:198-199`, pero `mapApifyItems:137` lee `"price-usd"` primero |
| **travelpayouts** | ❌ **descartado** | ✅ | `travelpayouts.ts:83-90` — no hay `market` ni `locale` en el query |

**Lo único que funciona bien:** el caché discrimina correctamente por mercado — `flightCacheKey` incluye `p.market, p.currency` (`request.ts:140-141`). No hay colisión entre mercados.

**Problema de modelado, no de plomería:** Ignav/gflights/liteapi usan **país ISO-2**; ITA usa **ciudad IATA**. `US → NYC` es una elección arbitraria colapsada 1:1 desde una relación 1:N (cotizar desde NYC ≠ desde LAX). La traducción debería ser una **capability del provider** (`posGranularity: "country" | "city"`), no una tabla global de 13 entradas.

### 3.3 One-way / round-trip / multi-city

- **One-way y round-trip:** soportados por todos, ramificando por `returnDate` presente (`client.ts:162`, `searchapi.ts:171`).
- **Multi-city / open-jaw: cero.** `grep` sobre `src/` y `services/` → 0 resultados. El tipo lo impide: `FlightResult` es `outbound` + `inbound | null`, sin `slices[]`.
- **LiteAPI es la excepción estructural:** `liteapi.ts:147-152` ya construye `legs[]` con `direction: OUTBOUND|INBOUND`. Es el único provider cuya forma nativa admitiría N tramos sin pelear.

### 3.4 Normalización y deduplicación

**Centralizada a medias.** `withAnnotations` cubre procedencia + USD (punto único, excelente). Pero **el mapeo de campos NO está centralizado**: cada provider tiene su `normalizeSegment`/`normalizeLeg`. `itamx.ts:37-68` y `gflights.ts:63-99` son copias casi literales. `num()` está duplicado idéntico **6 veces**.

**Campos que se pierden:**

| Campo | Quién lo pierde | Consecuencia |
|---|---|---|
| `bags` | todos menos ignav y liteapi | filtrar por equipaje **descarta en silencio toda fuente de referencia** (`filter.ts:159`) |
| `requiresSelfTransfer` | itamx, searchapi, apify | el sidecar gflights **sí lo produce** (`main.py:167`) pero `mapGflightsItems` no lo lee — se tira |
| `aircraft`, `operatingCarrier` | varios | menor |
| `cabinClass` | searchapi/liteapi lo copian **del request, no del resultado** | no refleja lo que realmente devolvió |

**Dedupe:** existe pero es deliberadamente intra-provider (`multiSearch.ts:62-70`). Ver limitación #4 en §2.3.

### 3.5 Concurrencia, timeouts, caché, costos

Detallado en §2.3 (puntos 7-10). Lo más relevante para el roadmap:

- **Timeouts en tres capas descoordinadas** (agregador 30s/90s, provider interno 15-80s, itamx calendar **hasta 6 min**). **Apify no tiene timeout** (`apify.ts:233-238`, `fetch` sin `AbortController`).
- **No hay contador de gasto en dinero.** `metrics.ts` cuenta llamadas; Apify (~$1/1k) y SearchApi no tienen presupuesto. El `ResearchBudget` sí acota, pero solo dentro del research.

### 3.6 Errores y fallback

Tres mecanismos superpuestos y descoordinados: `withReferenceFallback` (`registry.ts:38-61`, con `catch {}` **vacío sin logging**), circuit-breaker (solo lo consulta `aggregate.ts:92`), y cascada de fuentes (`dateSources.ts:62-68`, devuelve `null` en silencio).

**Errores tragados sin traza:** los sidecars devuelven `{"itineraries": [], "error": ...}` (`main.py:235`) y **`mapItamxItems` nunca lee el campo `error`** — un fallo del sidecar es indistinguible de "no hay vuelos".

**Flag zombi:** `config.ts:85` define `apifyFallback` (`GFLIGHTS_APIFY_FALLBACK`); `grep` no lo encuentra consumido en ningún lado.

### 3.7 Deuda técnica concreta

**Duplicación literal verificada:** `num()` ×6 · `normalizeSegment/Leg` ×2 (copy-paste) · `daysBetween()` ×2 idénticas · `todayUtc()` ×3 · `refResult()` ×3 · `mockPrice()` ×2 · bloque "más barato de las celdas" ×3 · `CABIN_MAP` ×2 **dentro del mismo provider** · el patrón `AbortController + setTimeout + fetch + catch + clearTimeout + if(!res.ok) throw` reescrito **9 veces**.

**Acoplamientos:**
- `itamx.ts:30`, `searchapi.ts:29`, `apify.ts:25` importan `buildGoogleFlightsUrl` **desde `gflights.ts`** — ITA Matrix depende del módulo de Google Flights.
- Los providers importan `@/lib/config` directamente → **imposible testear un provider con dos configs distintas en el mismo proceso**. Esto bloquea el testeo de multi-region.
- `FlightResult.ignavId` es un campo **específico de un proveedor dentro del tipo genérico**; todos los demás lo setean a `""` (7 ocurrencias). `providerRef` lo reemplaza pero nunca se eliminó.

**Comentarios que engañan:** `multiSearch.ts:152` dice *"deduplica por ignavId"* (es por firma) · `gflights-sidecar/main.py:73` dice `# no usado por fli` (sí se usa).

---

## 4. AUDITORÍA — MCP

### 4.1 Qué expone hoy

6 tools en `mcp-server/index.mjs` (el README dice 4 — desactualizado):

| Tool | Llama a |
|---|---|
| `search_flights` | `POST /api/flights` |
| `explore_dates` | `POST /api/flights/discovery` |
| `search_hotels` | `POST /api/hotels` |
| `score_options` | `POST /api/flights/score` |
| `parse_intent` | `POST /api/ai/parse-intent` |
| `run_research` | `POST /api/quote/research` |

### 4.2 Evaluación

**Lo correcto:** el MCP **no importa nada de `src/lib`** — es cliente HTTP puro. La decisión "dos superficies, un cerebro determinista" está bien ejecutada: no hay lógica duplicada de negocio, y `compactFlight()` evita inundar el contexto del modelo. Validación zod por tool, y zod otra vez en cada route.

**Lo que falta para el objetivo de "MCP complejo":**

1. **Ninguna tool expone `market`.** Verificado tool por tool: ni `search_flights` ni `explore_dates` ni `run_research` aceptan punto de venta. **La IA literalmente no puede pedir "buscame esto en mercado español"** aunque el motor sepa hacerlo. Es el gap #1 del MCP.
2. **Sin auth.** El MCP no manda credencial y la API no la pide.
3. **Sin tool de verificación de precio.** No hay `verify_price(itinerary)`. Es indispensable para cualquier estrategia: hoy el bot no puede confirmar que un precio estimado es real.
4. **Sin tools de comparación estructural** (round-trip vs one-way+one-way).
5. **Duplicación de forma:** `run_research` re-arma un `QuoteIntent` a mano (`:322-335`); `explore_dates` manda `departureDate` y `startDate` redundantes.
6. **`/api/quote/research` valida `preferences: z.any()`** (`route.ts:57`) — pesos negativos o `NaN` llegan al engine sin control. Las demás rutas sí validan.

### 4.3 Cómo debería estructurarse el sistema de tools

El principio que ya está bien y hay que sostener: **las tools son una fachada delgada sobre capacidades del motor; nunca contienen lógica de negocio.** Sobre eso, tres capas:

```
TOOLS DE DATO           search_flights, explore_dates, search_hotels,
(leen el motor)         get_price_calendar, verify_price ←NUEVA
                                   ↓
TOOLS DE CÁLCULO        score_options, compare_structures ←NUEVA
(deterministas, puras)  compare_markets ←NUEVA
                                   ↓
TOOLS DE ORQUESTACIÓN   run_research, parse_intent
(corren el ladder)
```

Requisitos transversales que hoy faltan: **`market` como parámetro de primera clase en toda tool de búsqueda**, un **`requestId` propagado** para trazar qué tool disparó qué llamada paga, y **auth compartida** entre web y MCP.

---

## 5. ANÁLISIS DE LAS IDEAS QUE TOCAN PARTE 1

### 5.1 Multi-region / cambio de mercado de venta

**Estado: PARCIAL — más cerca de lo esperado, bloqueado por 5 cosas concretas.**

Lo que **ya existe**: `market` en `FlightSearchParams` · propagación real hasta el provider (verificada end-to-end: `runResearch.ts:68` `market: move.market` → `paramsFor` → `params.market` → body de Ignav) · `pos.ts` con traducción país→ciudad · palanca `pos-sweep` escrita en el ladder · caché que discrimina por mercado.

**Los 5 bloqueantes** (todos citados en §2.3 y §3.2):
1. `FlightResult` sin campo `market`/`pos`
2. Ignav no separa mercado de moneda, y nada valida la combinación
3. `resolveSalesCity` cubre 13 países y falla en silencio
4. El override de `salesCity` pisa el market del request → **A/B de mercados da falso negativo**
5. Travelpayouts ignora `market` → sus precios no son comparables

**Sobre POS, legalidad y emisión — la parte que cambia el análisis.** La agencia **no emite**: Ignav devuelve links a OTAs (`client.ts:196-220`). Entonces:
- El riesgo no es "emitimos un ticket con POS ajeno" sino "mostramos un precio de otro mercado y el link manda a una OTA donde ese precio no aplica".
- Eso es un **riesgo de credibilidad ante el cliente**, no regulatorio — y se mitiga con una regla dura: **un precio de mercado alternativo solo se muestra como vendible si se verificó contra una fuente reservable en ese mismo mercado.** Si no se verificó, es `reference` y se etiqueta como tal. El sistema **ya tiene** esa distinción (`confidence: confirmed|estimated`, `kind: sellable|reference`) — hay que usarla, no inventarla.
- Riesgo real a vigilar: tarjeta de crédito emitida en país distinto al POS puede ser rechazada por la OTA, y las reglas tarifarias (residencia, moneda de cobro) pueden invalidar la tarifa en emisión. **Esto va como advertencia al vendedor, no como bloqueo.**

**Veredicto: IMPLEMENTAR, pero arreglando los 5 bloqueantes primero.** Es la idea de mayor relación valor/esfuerzo del pliego, porque el 70% ya está construido.

### 5.2 Expansión de providers

**Estado: viable, con deuda que hay que cerrar antes de crecer.**

La arquitectura *conceptual* está lista (registry + capabilities). La *mecánica* no: 3 registries paralelos hardcodeados, 9 copias del cliente HTTP, config importada directamente (impide testear un provider con dos configs).

**Recomendación: NO agregar providers hasta cerrar el "kit de provider"** (cliente HTTP único + normalización compartida + unificar los 3 registries bajo capabilities). Sin eso, cada provider nuevo cuesta 6 archivos y suma una copia más de `num()`. Con eso, cuesta 1 archivo.

### 5.3 Price intelligence

**Estado: NO EXISTE, y hay una confusión de vocabulario que conviene despejar.**

Lo que sí hay: normalización USD trazable (`fx.ts`) · distinción `confirmed`/`estimated` (**la pieza conceptual más valiosa del sistema**) · detección de oportunidad **dentro de una grilla** (`opportunity.ts`: `value ≤ p25 && belowMedian ≥ 10%`) · métricas de proveedor.

Lo que **no** hay: histórico de precios (nada se persiste — `metrics.ts` es en memoria y se pierde al reiniciar) · tracking temporal · AirHint ni equivalente · **verificación de precio como operación explícita**.

**Mi lectura crítica:** "AirHint / predicción de precios" es la pieza de **menor** valor del pliego para este producto. Predice si un precio va a bajar — útil para un viajero que decide cuándo comprar, irrelevante para una agencia que cotiza hoy y cierra hoy. **Recomiendo descartarlo** y redirigir ese esfuerzo a lo que sí falta: **`verify_price`** (re-cotizar un itinerario específico contra fuente reservable). Eso es el cimiento de toda la PARTE 2 y hoy no existe como operación de primera clase.

El histórico sí tiene valor, pero **derivado**: permitiría responder "¿este precio es bueno para esta ruta?" en vez de solo "¿es el más barato de esta grilla?". Es P2, no P0.

---

## 6. TABLA DE SCORING — PARTE 1

Escala 0-10. **Complejidad y Riesgo: más alto = peor.** Justificación obligatoria.

| # | Idea | Valor | Viabilidad | Compl. | Depend. | Riesgo | Difer. | Prio | Estado | Recom. |
|---|---|---|---|---|---|---|---|---|---|---|
| 1.1 | **Auth + rate-limit en API** | 9 | 10 | 2 | 0 | 1 | 1 | **P0** | No existe | **Implementar** |
| 1.2 | **`market`/`pos` en `FlightResult`** | 10 | 10 | 2 | 1.1 | 1 | 7 | **P0** | No existe | **Implementar** |
| 1.3 | **Fingerprint cross-provider** | 9 | 7 | 5 | — | 4 | 8 | **P0** | No existe | **Implementar** |
| 1.4 | **`verify_price` (tool + servicio)** | 10 | 8 | 4 | 1.2 | 2 | 8 | **P0** | No existe | **Implementar** |
| 1.5 | Arreglar 5 bloqueantes POS | 9 | 9 | 3 | 1.2 | 2 | 8 | **P0** | Parcial | **Implementar** |
| 1.6 | Kit de provider (HTTP+normalización) | 7 | 9 | 4 | — | 2 | 2 | **P1** | No existe | **Implementar** |
| 1.7 | Unificar 3 registries bajo capabilities | 7 | 8 | 4 | 1.6 | 3 | 2 | **P1** | Parcial | **Implementar** |
| 1.8 | Fix `empty` en circuit-breaker | 6 | 10 | 1 | — | 1 | 0 | **P1** | Bug | **Implementar** |
| 1.9 | Fix `inbound: null` en searchapi/apify | 7 | 9 | 2 | — | 1 | 0 | **P1** | Bug | **Implementar** |
| 1.10 | `market` en tools MCP | 9 | 10 | 2 | 1.2 | 1 | 7 | **P1** | No existe | **Implementar** |
| 1.11 | Pool de concurrencia + abort real | 6 | 8 | 4 | — | 3 | 1 | **P1** | No existe | **Implementar** |
| 1.12 | Telemetría de costo (dinero) | 7 | 9 | 3 | 1.1 | 1 | 3 | **P1** | No existe | **Implementar** |
| 1.13 | **Modelo `slices[]` (multi-city/open-jaw)** | 8 | 4 | **9** | 1.3, 1.6 | **7** | 9 | **P2** | No existe | **Investigar** |
| 1.14 | Expandir cantidad de providers | 6 | 7 | 5 | 1.6, 1.7 | 3 | 4 | **P2** | Parcial | **Postergar** |
| 1.15 | Histórico de precios | 5 | 7 | 5 | 1.3 | 3 | 6 | **P2** | No existe | **Investigar** |
| 1.16 | Retry/backoff con `Retry-After` | 5 | 9 | 3 | — | 1 | 0 | **P2** | No existe | **Implementar** |
| 1.17 | Eviction de caché (LRU) | 4 | 9 | 2 | — | 1 | 0 | **P2** | Bug lento | **Implementar** |
| 1.18 | **AirHint / predicción de precio** | 2 | 5 | 7 | 1.15 | 6 | 4 | **P3** | No existe | **Descartar** |

### Justificación de los scorings no obvios

**1.2 (`market` en `FlightResult`) — Valor 10, Complejidad 2.** Es agregar un campo opcional y poblarlo en `annotate.ts`, que ya es el punto único. Dos horas de trabajo. Pero **sin esto multi-region es imposible**, no difícil: no hay forma de distinguir dos precios de dos mercados. Máximo valor, mínimo costo — el mejor ítem del roadmap.

**1.3 (Fingerprint) — Viabilidad 7, no 10.** Parece trivial pero no lo es: requiere normalizar `flightNumber` (cada provider lo parsea distinto) y `departsAt` (formatos divergentes) **antes** de firmar. Riesgo 4 porque un fingerprint con falsos positivos fusionaría vuelos distintos — peor que no tenerlo. Necesita tests con datos reales de los 3 providers.

**1.4 (`verify_price`) — Valor 10.** Es el cimiento de toda la PARTE 2. Sin esto, cada estrategia que encuentre "una oportunidad" no puede confirmarla, y el sistema queda mostrando precios estimados como si fueran vendibles. Viabilidad 8 y no 10 porque el matching de "el mismo itinerario" depende de 1.3.

**1.13 (`slices[]`) — Complejidad 9, Riesgo 7.** Es el refactor más caro: toca el tipo núcleo (`FlightSearchParams`, `FlightResult`), los 7 providers, el scoring, el discovery, el quote builder y la UI. Riesgo alto de regresión sobre 549 tests. Valor 8 real (habilita multi-city, open-jaw, one-way combo), pero **P2 y "Investigar"**: hacer primero un spike con LiteAPI (el único con `legs[]` nativo) para medir el costo antes de comprometerse.

**1.18 (AirHint) — Valor 2, Descartar.** Ver §5.3: predice cuándo comprar; la agencia cotiza y cierra en el día. Resuelve un problema que este producto no tiene.

---

## 7. DEPENDENCIAS — PARTE 1

```
1.1 auth ──────────────────────────► (habilita deploy seguro y 1.12)
                                              │
1.2 market en FlightResult ──┬──► 1.5 fix POS ──┬──► [P2: multi-region]
                             └──► 1.10 MCP market ┘
                                              
1.6 kit provider ──► 1.7 unificar registries ──► 1.14 más providers
       │
       └──────────► 1.3 fingerprint ──┬──► 1.4 verify_price ──► [P2: toda estrategia]
                                      ├──► 1.15 histórico
                                      └──► 1.13 slices[] ──► [P2: multi-city / open-jaw]
```

**Camino crítico:** `1.2 → 1.5` (multi-region) y `1.3 → 1.4` (verificación). Son independientes entre sí y se pueden hacer en paralelo. Todo lo de PARTE 2 cuelga de 1.4.

**Orden que evita rehacer trabajo:**
1. `1.2` antes que cualquier cosa de POS — si no, se escribe lógica de comparación sobre datos que no se pueden distinguir.
2. `1.3` antes que `1.4` — verificar precio requiere saber qué es "el mismo vuelo".
3. `1.6` antes que `1.14` — agregar providers sobre la mecánica actual multiplica la duplicación.
4. `1.13` **después** de `1.3` y `1.6` — refactorizar el tipo núcleo con 9 copias del cliente HTTP y sin identidad de itinerario es multiplicar el dolor.

---

## 8. RIESGOS — PARTE 1

| # | Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|---|
| R1 | **API abierta gastando dinero** (40 llamadas Ignav/request sin auth) | Alta si se despliega | **Crítico** | 1.1 antes de cualquier deploy |
| R2 | **Comparación de mercados con falso negativo** por el override de `salesCity` | **Alta hoy** | Alto | 1.5 — invertir precedencia: el request gana, el panel es default |
| R3 | Fingerprint con falsos positivos fusiona vuelos distintos | Media | Alto | Tests con datos reales de los 3 providers; empezar estricto y relajar |
| R4 | Mostrar precio de otro mercado que la OTA no honra | Media | Alto (credibilidad) | Regla dura: alt-market solo `sellable` si se verificó con fuente reservable en ese mercado |
| R5 | `gflights` walled consume presupuesto indefinidamente (`empty` = sano) | **Ya ocurre** | Medio | 1.8 — `empty` repetido N veces abre el circuito |
| R6 | Refactor `slices[]` rompe regresivamente | Alta si se apura | Alto | Spike acotado con LiteAPI primero; no tocar el tipo hasta medir |
| R7 | Timeout que no aborta → se paga una llamada descartada | Media | Medio | 1.11 — `AbortController` real |
| R8 | Caché sin eviction → leak en proceso long-running | Media | Medio | 1.17 |
| R9 | Contradicción `market`/`currency` en Ignav sin validar | Media | Medio | Validar en `request.ts`: si provider no separa, derivar moneda del market y avisar |

---

## 9. ROADMAP — PARTE 1

### Tanda A — Higiene y cimientos (P0, desbloquea todo)

1. **Auth + rate-limit** (`1.1`) — middleware con API key compartida web↔MCP.
2. **`market`/`pos` en `FlightResult`** (`1.2`) — campo opcional poblado en `annotate.ts`.
3. **Arreglar los 5 bloqueantes POS** (`1.5`) — invertir precedencia del override, ampliar tabla, avisar cuando no hay mapeo, validar `market`/`currency` contradictorios.
4. **Fix `empty` en circuit-breaker** (`1.8`) y **`inbound: null`** (`1.9`) — dos bugs de correctitud, baratos.

*Criterio de salida: se puede correr la misma búsqueda en AR y US y distinguir los resultados por procedencia.*

### Tanda B — Identidad y verificación (P0)

5. **Fingerprint cross-provider** (`1.3`) — normalizar carrier/flightNumber/timestamp, luego firmar. Con tests sobre datos reales.
6. **`verify_price`** (`1.4`) — servicio interno + tool MCP. Re-cotiza un itinerario contra fuente reservable y devuelve `confirmed | changed | gone`.
7. **`market` en tools MCP** (`1.10`).

*Criterio de salida: el bot puede decir "encontré X a USD 1.020 en mercado BR" y confirmarlo o desmentirlo.*

### Tanda C — Escalabilidad del motor (P1)

8. **Kit de provider** (`1.6`) — cliente HTTP único, normalización compartida, config inyectada.
9. **Unificar los 3 registries** bajo capabilities (`1.7`).
10. **Pool de concurrencia + abort real** (`1.11`), **telemetría de costo** (`1.12`).

### Tanda D — Investigación (P2, no comprometer aún)

11. **Spike `slices[]`** (`1.13`) — con LiteAPI, medido, sin tocar el tipo núcleo hasta tener el número.
12. **Histórico de precios** (`1.15`) — solo si la Tanda B muestra que hace falta.

**Descartado:** AirHint / predicción (`1.18`).

---

## 10. PROPUESTAS ADICIONALES DEL ARQUITECTO

Solo las que surgen del código, no de un catálogo.

### P-A1. `PriceProvenance` como objeto, no como campos sueltos

**Problema:** la procedencia hoy son 8 campos planos en `FlightResult` (`fetchedAt`, `confidence`, `kind`, `fxRate`, `fxAsOf`, `fxStale`, `currencyNormalizedFrom`, + el `market` que falta). Crece cada vez que se agrega una dimensión, y `annotate.ts` los puebla uno a uno.
**Por qué:** multi-region agrega `market`; verificación agregará `verifiedAt`/`verifiedAgainst`. Sin agrupar, el tipo se vuelve inmanejable.
**Dónde:** `types.ts` + `annotate.ts`. **Dependencia:** hacerlo *junto* con 1.2, no después. **Prioridad:** P0 (es el mismo trabajo). **Impacto:** evita re-tipar dos veces.

### P-A2. Validar coherencia `market`↔`currency` según capability del provider

**Problema:** `request.ts:74-79` acepta `market=AR, currency=USD` para Ignav, que es contradictorio por diseño del proveedor (`config.ts:282-284`). Nadie avisa; el resultado es un precio en una moneda que el usuario no pidió.
**Por qué:** multi-region va a generar exactamente estas combinaciones.
**Dónde:** nueva capability `separatesCurrencyFromMarket: boolean` + validación en `request.ts`. **Prioridad:** P0 (parte de 1.5). **Impacto:** evita una clase entera de bugs silenciosos.

### P-A3. `empty` persistente debe abrir el circuito

**Problema:** `metrics.ts:23-25`. Ya detallado (R5). **Dónde:** `metrics.ts`. **Prioridad:** P1. **Impacto:** deja de gastar tiempo y presupuesto en un provider muerto.

### P-A4. Leer el campo `error` de los sidecars

**Problema:** los sidecars devuelven `{"itineraries": [], "error": ...}` y el mapper descarta `error` — un fallo es indistinguible de "no hay vuelos". Esto envenena las métricas (cuenta `empty` = sano) y la cascada de fuentes.
**Dónde:** `itamx.ts`, `gflights.ts`. **Prioridad:** P1. **Impacto:** observabilidad real de los sidecars; complementa P-A3.

### P-A5. Sacar `ignavId` del tipo genérico

**Problema:** `FlightResult.ignavId` es un campo de un proveedor en el tipo de todos; 7 providers lo setean a `""`. `providerRef` ya existe para esto.
**Dónde:** `types.ts` + migración de usos. **Prioridad:** P2. **Impacto:** bajo hoy, pero cada provider nuevo copia el vicio.

### P-A6. Un `requestId` que atraviese todo

**Problema:** no hay forma de responder "¿qué disparó estas 40 llamadas a Ignav?". Las métricas son por proveedor, agregadas, sin correlación.
**Por qué:** cuando la IA orqueste estrategias, la pregunta "¿qué estrategia gastó el presupuesto?" va a ser diaria.
**Dónde:** generado en la route, propagado por `FlightSearchParams` hasta `metrics.ts`. **Dependencia:** 1.12. **Prioridad:** P1. **Impacto:** hace auditable el gasto por decisión.

---

## 11. CONCLUSIÓN ARQUITECTÓNICA — PARTE 1

### ¿La arquitectura está preparada para esta evolución?

**Sí, con reservas concretas.** La separación de capas es correcta y está ejecutada con disciplina: el motor es determinista, la anotación es central, el scoring es puro, el presupuesto tiene tope duro. Nada de lo que propone el pliego exige tirar abajo lo construido. Lo que falta es **modelo de datos** (POS e identidad de itinerario) más que arquitectura.

La única excepción es **multi-city / open-jaw**, que sí exige refactor del tipo núcleo. Por eso queda en "Investigar", no en "Implementar".

### ¿Qué hay que corregir antes?

Tres cosas, en orden:
1. **Auth** — no es opcional si esto sale de `localhost`.
2. **`market` como dato de primera clase en el resultado** — sin esto, multi-region no se puede ni testear.
3. **Identidad de itinerario cross-provider** — sin esto, ninguna estrategia comparativa es verificable.

### ¿Qué conviene construir primero?

`1.2` (campo `market`) y `1.3` (fingerprint), en paralelo. Son baratos, desbloquean todo lo demás, y **si se construyen después de las estrategias hay que rehacer las estrategias**.

### ¿Qué ideas tienen sentido implementar?

Multi-region (con los 5 fixes), `verify_price`, kit de provider, telemetría de costo.

### ¿Qué investigar antes?

`slices[]`/multi-city (spike con LiteAPI), histórico de precios. **Descartar:** AirHint.

### Separación de responsabilidades

Para que las capas no se pisen, la regla que **ya está implícita en el código** y conviene volver explícita:

| Capa | Responsabilidad | NO le corresponde |
|---|---|---|
| **PROVIDER** | Hablar un protocolo externo y devolver `FlightResult` crudo normalizado | Política, fallback, markup, FX, caché |
| **REGISTRY** | Componer providers, decorar (anotación, fallback), rutear **por capability** | Conocer providers por `id ===` |
| **MOTOR** | Buscar, agregar, deduplicar, normalizar a USD, scorear, acotar presupuesto | Elegir *qué* estrategia probar |
| **MCP** | Fachada delgada: exponer capacidades del motor como tools | Cualquier lógica de negocio |
| **BOT** | Elegir *qué* probar, en *qué orden*, y *cuándo parar*. Explicar | Calcular precios, rankear, convertir moneda |
| **BOOKING** | Resolver links / emisión, verificar precio | Decidir qué mostrar |

La línea que **no** se debe cruzar nunca, y que hoy el código respeta: **la IA nunca es fuente de precio, ranking ni conversión.** Todo lo que sea número sale del motor determinista. Esa disciplina es el activo más valioso del proyecto y hay que protegerla cuando se expandan las estrategias.

---

*Continúa en `AUDITORIA-PARTE2-BOT-ESTRATEGIAS.md`.*
