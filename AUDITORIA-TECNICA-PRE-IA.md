# Auditoría técnica y preparación del sistema — Pre-IA

> Sesión de cierre de fase antes del salto a IA. Objetivo: dejar el sistema
> **estable → rápido → modular → tolerante a fallos → multi-proveedor → IA-ready**.
> **No se modificó código.** Este documento es diagnóstico + plan para decidir qué ejecutar.
>
> Fecha: 2026-08-28 · Basado en el código real del repo + pruebas en vivo de los sidecars.
> Complementa (no reemplaza) a `AUDITORIA-CALENDARIO-MATRIX.md`, `PLAN-CALENDARIO.md` y
> `docs/ESTADO-SESION.md`, que siguen vigentes para el subsistema de calendario/matrix.

---

## 0. Actualización post-ejecución (2026-08-29) — qué de esto YA se resolvió

> Este bloque **corrige y supera** partes del diagnóstico de abajo. El plan
> `PLAN-PISO-PRE-IA-v2.md` se ejecutó en tandas; lo hecho hasta ahora:

- **✅ Git inicializado** (P2 resuelto): repo bajo control de versiones, commit inicial +
  un commit por tanda. `.gitignore` endurecido (venv, `__pycache__`, `graphify-out/`, `.env.local`).
- **✅ Fallback Apify cortado** (P1/L1 resueltos): `GFLIGHTS_APIFY_FALLBACK=false` por defecto
  y **el fallback ya no vive dentro de `gflights.ts`** (P7 resuelto). `gflights` es una HOJA
  pura: fli vacío → `[]`, fli caído → lanza. La política del híbrido de Google Flights vive
  en la orquestación (`registry.withReferenceFallback`): **gflights (primario) → SearchApi
  (fallback SIN muro)**. Apify sale del camino.
- **✅ ITA tiene calendario de mes NATIVO** (corrige §7 y el "±2"): `summarizer:"calendar"`
  sobre el mismo `/v1/search` de itamx → **mes × rango de noches en 1 llamada** (confirmado en
  vivo: EZE→MIA, 30 días, noches 7–10 = 46 filas, ~32 s, USD + salesCity respetados).
  Endpoint `POST /calendar-native` en el sidecar; `itamxDurationSweep` es nativo-first con el
  loop viejo de fallback. El **±2 aplica SOLO al modo de fecha exacta**, no al calendario.
- **✅ Fuentes de referencia normalizadas nuevas** (aporta a §11 IA-ready): `searchapi`
  (Google Flights sin muro, `provider="searchapi"`, referencia) y `travelpayouts` (calendario
  de precios gratis/cacheado, alimenta `/calendar`). Ambas con su forma de respuesta
  confirmada en vivo contra las APIs reales.
- **✅ Hoteles con cache + timeout** (L4 resuelto): `hotels/client.ts` ahora cachea la búsqueda
  (TTL de agencia) y usa `AbortController` (15 s) en las dos llamadas a LiteAPI.
- **⏳ Pendiente** (documentado, no ejecutado en esta pasada): el **orquestador único** de
  búsqueda-por-fecha (P4/P5: unificar timeout/breaker/métricas en las rutas calendar/matrix/
  discovery, hoy con cascada propia) y la extensión completa del **modelo de datos IA-ready**
  (condiciones de tarifa, `fetchedAt`, `estimated|confirmed` por ítem). El `FlightResult` ya
  codifica procedencia básica (`provider` = fuente, `bookable` = vendible vs. referencia).
- **⏳ Deploy (P3)**: sin decidir (VM vs. serverless). Asunción por defecto: **VM** (los
  sidecars siguen siendo válidos). No bloquea lo anterior.

---

## 1. Resumen ejecutivo

El sistema está **mejor construido de lo que el síntoma "latencia alta" sugiere**. La
arquitectura de vuelos multi-proveedor (interfaz `FlightProvider` + contrato de
capacidades + registry + agregador con timeout/circuit-breaker/métricas) es sólida y
genuinamente provider-agnóstica en el camino principal de búsqueda. Hay 135+ tests y
buena separación de responsabilidades en las funciones puras.

Los problemas reales, ordenados por impacto:

1. **🔴 GFLIGHTS está caído por el muro anti-bot de Google — CONFIRMADO EN VIVO HOY.** No
   es un bug de código: `fli` devuelve payload vacío para TODAS las rutas. El sidecar está
   sano. Lo grave no es que falle (tiene fallbacks), sino que **cuando falla, dispara un
   scraper pago de Apify de forma síncrona y silenciosa** (20–60 s bloqueantes, ~$1/1k).
   Eso es, muy probablemente, **una fuente central de la "latencia alta" percibida** y de
   costo invisible.
2. **🔴 El proyecto NO está bajo control de versiones (no hay git).** Para "preparar el
   piso" esto es lo primero: sin git no hay red de seguridad para los refactors que siguen.
3. **🔴 La arquitectura está atada a la máquina de desarrollo** (dos sidecars Python en
   `localhost`, cache y métricas en memoria por proceso). Tal como está, **no sobrevive a
   un deploy serverless/multi-instancia** (ej. Vercel): gflights e itamx quedarían muertos
   y el cache/circuit-breaker se reiniciaría en cada request.
4. **🟠 Resiliencia desigual:** el circuit-breaker y las métricas SOLO actúan en la búsqueda
   principal. Las rutas de calendario/matrix/discovery reimplementan su propia cascada con
   `catch {}` silencioso, sin métricas ni breaker → un proveedor caído se sigue golpeando en
   cada request y sus fallos son invisibles en el semáforo.
5. **🟡 Complejidad por múltiples subsistemas que resuelven "precio por fecha"** (calendar
   1-D, cheapest, matrix fecha×fecha, matrixFanout, discovery salida×noches, + variantes por
   proveedor). Es exactamente la superposición que ya documentó `AUDITORIA-CALENDARIO-MATRIX.md`
   (CH-1…CH-8) y que `PLAN-CALENDARIO.md` propone colapsar en un motor único.
6. **🟡 El modelo de datos de vuelo pierde información** en dos puntos: (a) las celdas de
   grilla son itinerarios sintéticos mínimos (sin aerolínea/horario reales, por diseño), y
   (b) el `FlightResult` canónico **no tiene campos para condiciones de tarifa
   (cambio/cancelación), marca de tarifa, ni detalle de equipaje** — datos que la IA
   necesitará para comparar con confianza.

**Veredicto de piso:** con ~2–3 días de trabajo de fontanería (git, desactivar el Apify
silencioso, unificar resiliencia, extraer un orquestador de búsqueda-por-fecha, y extender
el modelo de datos con procedencia) el sistema queda listo para la capa de IA sin rehacer
arquitectura. **No hace falta reescribir nada grande.**

---

## 2. Estado actual del sistema

**Stack:** Next.js 15.5 (App Router) + React 19 + TypeScript 5.7 + Zod. Vitest (135+ tests).
Sin dependencias de estado externas (todo en memoria/archivo). Node runtime.

**Proveedores de vuelos:**

| id | Rol | Reservable | Estado hoy (verificado) |
|---|---|---|---|
| `ignav` | Motor de negocio (emite, con markup) | ✅ | Key real cargada (sandbox). Único reservable garantizado. |
| `liteapi` | 2ª fuente reservable (con markup) | ✅ | Key prod real. Funciona. Su *matrix* nativo da 403 (falta "matrix enablement"). |
| `gflights` | Referencia (Google Flights, sidecar `fli`) | ❌ | **Sidecar UP y sano, pero fli devuelve vacío → muro anti-bot (confirmado en vivo).** |
| `itamx` | Referencia (ITA Matrix, sidecar) | ❌ | **Sidecar UP.** Funciona pero LENTO (minutos por sweep). |
| `apify-gflights` | Referencia (scraper pago) | ❌ | Token real, `APIFY_USE_MOCK=false`. Es el fallback silencioso de gflights. |

**Hoteles:** LiteAPI (2 llamadas: `/data/hotels` → `/hotels/rates`) + markup propio. USD.

**Config de runtime confirmada** (`.env.local`): todos los mocks en `false` (llamadas
reales), `FLIGHTS_PROVIDERS=ignav,liteapi,gflights,itamx`, `GFLIGHTS_APIFY_FALLBACK=true`,
`DEFAULT_MARKET=US/USD`, `CACHE_TTL_MINUTES=20`. No existe `.runtime-settings.json` (el panel
aún no sobreescribió nada).

**Sidecars:** gflights `:8791` y itamx `:8790` ambos respondiendo `/health` OK al momento de
la auditoría. Levantan con `npm run dev:all` o manualmente. **No recargan solos** al cambiar
`main.py`.

---

## 3. Problemas encontrados (índice)

Detalle en las secciones siguientes. Resumen con prioridad:

| # | Problema | Sec. | Prio |
|---|---|---|---|
| P1 | gflights walled + fallback Apify síncrono/silencioso (latencia + costo) | 4, 5 | 🔴 |
| P2 | Sin control de versiones (git) | 8 | 🔴 |
| P3 | Arquitectura atada a sidecars localhost + estado en memoria (no prod-ready) | 8 | 🔴 |
| P4 | Circuit-breaker/métricas ausentes en calendar/matrix/discovery | 9 | 🟠 |
| P5 | Cascadas de ruta duplicadas (calendar/matrix/discovery reimplementan lo mismo) | 8 | 🟠 |
| P6 | itamx sweep en modo mes = minutos de latencia | 4 | 🟠 |
| P7 | Proveedor que llama a otro proveedor (gflights→apify) — acoplamiento | 6 | 🟠 |
| P8 | Contrato de capacidades mentiroso (liteapi declara bookingLinks pero no lo implementa) | 6 | 🟠 |
| P9 | Múltiples motores de "precio por fecha" superpuestos | 7 | 🟡 |
| P10 | Modelo de datos sin condiciones de tarifa / procedencia | 9, 11 | 🟡 |
| P11 | Hoteles sin cache ni timeout | 4, 9 | 🟡 |
| P12 | "Vacío por costo" vs "vacío por sin-vuelos" confundidos | 9 | 🟡 |
| P13 | Cache sin coalescing ni tope de tamaño | 4, 9 | 🟡 |
| P14 | Mezcla de monedas al comparar (sin FX) | 7 | 🟡 |
| P15 | hotelId duplicado → key/selección ambigua | 9 | 🟢 |
| P16 | Semántica de `bags` inconsistente entre proveedores | 9 | 🟢 |

---

## 4. Análisis de latencia

**Dónde se genera realmente (no solo dónde existe):**

### 🔴 L1 — Fallback Apify síncrono cuando gflights está walled *(la causa más probable del síntoma)*
- **Evidencia:** `providers/gflights.ts:190-242` → si `fli` responde vacío (lo hace HOY,
  confirmado), llama `tryApifyFallback` → `apify.ts:230` usa
  `run-sync-get-dataset-items`, que **bloquea hasta que termina el scraper** (20–60 s), y
  **sin `AbortController` propio** — solo lo capea el `referenceTimeout` de 90 s del agregador.
- **Impacto:** cada búsqueda que incluya la referencia gflights, con fli caído, paga y espera
  un scrape de Apify. Es lento **y** cuesta plata de forma invisible.
- **Matiz importante:** el front-end ya separa reservables (rápidos, se muestran ya) de
  referencia (lentos, no bloquean la UI). Así que esto no congela la pantalla, pero sí genera
  la sensación de "sigue cargando" + costo. En las rutas de calendario/matrix/discovery el
  fallback Apify **no** se dispara (esas llaman al sidecar directo), solo en `/api/flights`.

### 🟠 L2 — itamx sweep en modo "mes × noches"
- `discovery/route.ts:183-193` + `itamxCalendar.ts:153-194`: con itamx en `FLIGHTS_PROVIDERS`
  y gflights walled, el modo mes cae al **sweep de ITA Matrix**: 1 llamada `/calendar` por
  cada valor de noches, y cada `/calendar` loopea por día dentro de ITA (lento de fábrica).
  Timeout `max(120s, days*12s)`. **Puede tardar minutos.**
- **Impacto:** el modo mes se siente colgado cuando gflights no responde.

### 🟠 L3 — Timeout de referencia de 90 s por proveedor
- `aggregate.ts:84`. Una búsqueda con itamx tildado espera hasta 90 s a esa fuente. Correcto
  que no bloquee a los reservables, pero el spinner de referencia queda vivo mucho tiempo.

### 🟡 L4 — Hoteles sin cache ni timeout
- `hotels/client.ts`: 2 llamadas **secuenciales** (`/data/hotels` → `/hotels/rates`), **sin
  `AbortController`** y **sin cache** (a diferencia de vuelos). Repetir la misma búsqueda
  re-paga y re-espera; una llamada colgada de LiteAPI bloquea el request indefinidamente.

### 🟡 L5 — Cache sin request-coalescing ni tope
- `cache.ts`: dos requests idénticas concurrentes ejecutan el `producer` dos veces (no hay
  "single-flight"). En fan-out con combos repetidos, o dos usuarios buscando lo mismo, se
  duplican llamadas pagas. Además el `Map` no tiene tope de tamaño (fuga lenta de memoria en
  procesos largos).

### 🟢 L6 — Round-trips desperdiciados a gflights
- calendar/discovery/matrix ponen gflights primero en la cascada; hoy siempre vuelve vacío →
  se pierde 1 ida-y-vuelta al sidecar antes de caer a liteapi/itamx/ignav. Barato, pero es
  trabajo inútil mientras el muro siga.

**Lo que ya está BIEN (no tocar):** fan-out en paralelo (`Promise.allSettled`), separación
reservable-rápido / referencia-lento en el front, cache TTL en vuelos, timeouts por proveedor
en el agregador, secuencia `searchSeq` para invalidar referencias viejas.

---

## 5. Auditoría de GFLIGHTS

**Diagnóstico (con evidencia en vivo de esta sesión):**

- Probé el sidecar directo hoy:
  - `POST /search` EZE→MIA → `{"itineraries":[]}`
  - `POST /search` JFK→LAX → `{"itineraries":[]}`
  - `POST /price-graph` EZE→MIA → `{"days":[]}`
- El sidecar responde `200 OK` y `/health` sano. **El problema NO es de implementación,
  estructura de datos ni del sidecar.** Es el **muro anti-bot/consent de Google**: la API
  interna responde 200 con payload RPC nulo, y `fli` (paquete `flights` 0.9.0, sin
  proxy/cookies/rotación) lo mapea a vacío. Coincide con lo ya anotado en `ESTADO-SESION.md §5`.

**Qué depende de gflights y qué impacto tiene que falle:**

| Consumidor | Qué pasa si gflights=vacío |
|---|---|
| Búsqueda principal (referencia) | Cae a Apify (pago/lento) → **este es el daño real** |
| Calendario 1-D | Cae a liteapi (loop reservable, funciona) → OK, sin Apify |
| Matrix fecha×fecha | Cae a fan-out Ignav (pago, capeado) → OK, sin Apify |
| Discovery salida×noches | Cae a itamx sweep (lento) o fan-out reservable → OK, sin Apify |
| Booking-links de itinerarios gflights | Devuelve `[]` → la UI cae al deep link de Google |

Es decir: **gflights aporta 0 hoy, pero el sistema no se cae** gracias a los fallbacks. El
único efecto tóxico es el fallback Apify en la búsqueda principal.

**¿Vale la pena repararlo / reemplazarlo / dejarlo como opcional?**

- **Reparar de raíz** (que fli deje de estar walled) requiere infra anti-bot: proxies
  residenciales + rotación de UA + manejo de cookies/consent, o migrar a `gflights-rs` (Rust,
  anti-bot de fábrica). Es un proyecto en sí mismo, con mantenimiento continuo. **No lo
  recomiendo ahora**: gflights es *referencia*, no reservable; su valor es "segunda opinión de
  precio", no cotizar.
- **Recomendación (piso):**
  1. **Cortar el sangrado ya:** poner `GFLIGHTS_APIFY_FALLBACK=false` (o exigir opt-in
     explícito por búsqueda). Así gflights walled = simplemente 0 resultados, sin costo ni
     latencia sorpresa. Apify queda disponible pero solo si el vendedor lo pide a propósito.
  2. **Dejar gflights como oportunista/opcional:** cuando el muro afloje, suma; cuando no,
     no molesta. El contrato de capacidades ya permite enchufarlo/desenchufarlo sin tocar UI.
  3. **La referencia confiable pasa a ser la que YA funciona:** liteapi (reservable, real) +
     itamx (referencia real, aunque lento y opt-in). gflights/Apify quedan de bonus.
  4. **Futuro (si se prioriza referencia gratis y rápida):** evaluar `gflights-rs` como
     sidecar alternativo. Documentarlo, no ejecutarlo en esta fase.

**Arquitectura para no depender de un único proveedor:** ya existe (registry + capabilities +
agregador). El paso pendiente es que **la política de fallback viva en la orquestación, no
dentro del provider** (ver §6, P7) — así "gflights→apify" deja de ser un acople escondido y
pasa a ser una regla explícita y configurable.

---

## 6. Auditoría del sistema de proveedores

**Lo bueno (arquitectura real, no aspiracional):**
- `FlightProvider` (interfaz común) + `FlightCapabilities` (contrato explícito: `priceCalendar`,
  `nativeMatrix`, `reservableSearch`, `bookingLinks`) + `registry.ts` + `aggregate.ts`
  (timeout + circuit-breaker + métricas por proveedor, `Promise.allSettled`). Esto **es**
  provider-agnóstico y tolerante a fallos en el camino principal.
- Normalización por proveedor a un `FlightResult` común, con dedupe por firma de itinerario
  que incluye el proveedor (a propósito: no fusiona reservable vs referencia).

**Dependencias ocultas / deuda (lo que impide que sea 100% agnóstico):**

- **P7 🟠 Un proveedor llama a otro.** `gflights.ts` invoca a `apifyGoogleFlightsProvider`
  internamente. Un provider debería ser una hoja; la política "si A vacío probá B" pertenece
  a la capa de orquestación. Hoy está enterrada y no se ve en el semáforo.
- **P8 🟠 Contrato de capacidades mentiroso.** `liteapi` declara `bookingLinks:true` y
  `nativeMatrix:true`, pero **no implementa `getBookingLinks`** y su matrix da 403. Un
  consumidor que confíe en la capability se rompe. Las capabilities deberían reflejar lo que
  realmente funciona (o distinguir "soportado" de "habilitado").
- **P5 🟠 Cascadas keyed-by-id fuera del agregador.** `calendar/route.ts`,
  `matrix/route.ts` y `discovery/route.ts` deciden con `providers.includes("gflights")`,
  mapas `NATIVE_MATRIX`, `nativeOrder=["liteapi","gflights"]`, etc. El contrato de
  capacidades solo se aplica a medias: el *qué* lo dice la capability, pero el *cómo llamar*
  sigue hardcodeado por id, repetido en 3 rutas.
- **P4 🟠 Resiliencia solo en un camino.** El circuit-breaker y las métricas están en
  `aggregate.ts`. Las 3 rutas de fecha usan `cached(...)` + `catch {}` directo, sin registrar
  ni respetar el breaker. Resultado: el semáforo del panel no ve los fallos de
  calendario/matrix, y un itamx caído se sigue golpeando cada vez.

**Qué debería pasar en cada escenario (contrato deseado — hoy parcial):**

| Escenario | Hoy | Debería |
|---|---|---|
| Proveedor OK | Aporta resultados | ✅ igual |
| Proveedor lento | Timeout 30/90 s por tipo | ✅ pero unificar el valor y aplicarlo en TODAS las rutas |
| Resultados incompletos | Se muestran como completos | Marcar "parcial" (procedencia) — ver §9 P12 |
| Proveedor falla | `allSettled` lo ignora (main) / `catch{}` (rutas) | Registrar métrica + breaker SIEMPRE |
| Dos proveedores = mismo vuelo | Se conservan ambos (por diseño) | OK para reservable vs ref; falta regla "mismo reservable, elegir más barato vendible" |
| Un proveedor tiene capacidad que otro no | Capabilities lo modela | ✅ pero corregir P8 (capabilities honestas) |

---

## 7. Auditoría de búsqueda flexible / calendario / matrix

Este subsistema **ya fue auditado en profundidad** en `AUDITORIA-CALENDARIO-MATRIX.md`
(casos CH-1…CH-8, comparación de arquitecturas A/B/C, y el "motor único, formas
seleccionables, IA que elige") y planificado en `PLAN-CALENDARIO.md`. **No lo repito; lo
confirmo y lo conecto con el resto del piso.**

**Confirmación técnica de "múltiples sistemas que resuelven lo mismo" (P9 🟡):**
existen ~8 módulos para variantes de "precio por fecha":
`calendar.ts` (1-D), `cheapest.ts` (loop), `matrix.ts` (fecha×fecha),
`matrixFanout.ts`, `discovery.ts` (salida×noches), + `gflightsCalendar`, `gflightsMatrix`,
`itamxCalendar` (sweep), `liteApiMatrix`. Cada uno con su propia cascada y cache. No es un
bug — funciona — pero es la mayor fuente de complejidad/mantenimiento y el candidato #1 a
colapsar en el motor único que ya diseñó `PLAN-CALENDARIO.md`.

**Hallazgos transversales que tocan el piso (ya listados en la auditoría de calendario, los
elevo porque afectan a la IA):**
- **P14 🟡 Mezcla de monedas (CH-3):** al comparar celdas/fuentes no hay normalización FX. Si
  una fuente responde en otra moneda, el "más barato" es inválido. La IA **no puede** rankear
  sobre precios en monedas mezcladas.
- **P12 🟡 "Vacío por costo" ≠ "vacío por sin-vuelos" (CH-5/CH-6):** el cap centrado y la
  reproyección dejan celdas vacías que la UI/IA no distingue de "no hay vuelo".
- **Pasajeros ignorados en algunos precios de referencia (CH-4).**

---

## 8. Problemas de arquitectura

- **P2 🔴 Sin git.** `git rev-parse` confirma que la carpeta no es repo. Es lo primero del
  "piso": todos los refactors que siguen necesitan una red de seguridad. `git init` + commit
  inicial + `.gitignore` (ya existe) antes de tocar nada.
- **P3 🔴 Atado a la máquina de dev.** gflights e itamx son sidecars Python en `127.0.0.1`;
  el cache y las métricas viven en memoria del proceso Node (`cache.ts` en `Map` de módulo;
  métricas en `globalThis`). Consecuencias:
  - Si algún día se despliega en serverless/multi-instancia, **gflights e itamx dejan de
    existir** (no hay localhost) y **cache/circuit-breaker se reinician en cada invocación**.
  - Hay que **decidir el target de deploy** (VM/contenedor de larga vida con los sidecars, vs
    serverless). Esa decisión condiciona todo lo demás y **debería tomarse antes de la IA**.
- **P5 🟠 Duplicación de orquestación.** Las 3 rutas de fecha repiten: `cachedSearcher`,
  `hasPrices`, cascada try/catch, armado de claves de cache. Extraer un
  **orquestador de búsqueda-por-fecha** único (que reciba la "forma" y la lista de fuentes por
  capacidad, y aplique breaker+métricas+timeout como el agregador) elimina la repetición y
  cierra P4 de paso.
- **Acoplamientos a abstraer:** política de fallback (P7), selección de fuente por id (P5),
  fallback Apify (P1). Todos apuntan a lo mismo: **una capa de orquestación explícita** por
  encima de los providers.
- **Escalabilidad:** hoy se asume "Ignav sin rate limit" para disparar hasta 60 combos en
  paralelo (`multiSearch.ts:55`) y 40 en discovery. Si esa premisa cambia, no hay límite de
  concurrencia global. Barato de blindar (un semáforo de concurrencia).
- **¿Preparada para IA?** Sí en lo estructural (funciones puras, tipos, normalización), **con
  dos huecos**: (a) no hay un "envelope" de resultado uniforme entre rutas, y (b) falta
  procedencia/normalización de moneda (ver §11).

---

## 9. Problemas de robustez

- **P4 🟠 Fallos silenciosos e invisibles** en calendar/matrix/discovery (`catch {}` sin
  registrar). El semáforo del panel solo ve el camino principal.
- **P11 🟡 Hoteles sin timeout** (`hotels/client.ts`): una llamada colgada de LiteAPI bloquea
  el request sin corte. Y sin cache (re-costo).
- **P12 🟡 Resultados parciales tratados como completos:** grilla con celdas vacías se
  devuelve como éxito, sin señal de "esto está incompleto/estimado".
- **P13 🟡 Sin request-coalescing** (thundering herd en cache miss) ni tope de cache.
- **P15 🟢 hotelId duplicado:** `HotelResults.tsx:164` usa `key={r.id}-${idx}` (enmascara el
  choque de React), pero la selección compara `r.id === selectedId` → hoteles con id repetido
  de LiteAPI se seleccionan juntos.
- **P16 🟢 Semántica de `bags` inconsistente:** Ignav mapea cantidad (`carry_on`, `checked`);
  liteapi mapea booleano `hasCarryOnBag ? 1 : 0`. El filtro `requireCarryOn` los trata igual,
  pero "1" significa cosas distintas. La IA lo interpretaría mal.
- **Bien resueltos:** validación Zod en todas las rutas, `Number()`/NaN guards, `allSettled`
  en fan-out, invalidación por `searchSeq`, circuit-breaker (donde aplica), abort en los
  sidecars de vuelos.

---

## 10. Oportunidades de optimización (Problema → causa → impacto → solución → prioridad)

| Problema | Causa | Impacto | Solución propuesta | Prio |
|---|---|---|---|---|
| Latencia/costo en búsqueda con gflights | fli walled + fallback Apify síncrono | Espera 20–60 s + $ silencioso | `GFLIGHTS_APIFY_FALLBACK=false`; Apify solo opt-in explícito | 🔴 |
| Sin red de seguridad para refactors | No hay git | Cualquier cambio es irreversible | `git init` + commit inicial | 🔴 |
| No sobrevive a prod | Sidecars localhost + estado en memoria | gflights/itamx/cache mueren en serverless | Decidir target de deploy; si serverless, mover cache a Redis y sidecars a servicio propio | 🔴 |
| Fallos invisibles + breaker parcial | Resiliencia solo en agregador | Semáforo ciego; proveedor caído se golpea siempre | Orquestador único con métricas+breaker para TODAS las rutas | 🟠 |
| 3 rutas repiten cascada | Falta capa de orquestación | Bug se arregla 3 veces; inconsistencias | Extraer `dateSearchOrchestrator(shape, sources)` | 🟠 |
| Modo mes lento | itamx sweep (ITA loopea por día) | Minutos de espera | Presupuesto de llamadas + timeout corto + marcar "estimando"; priorizar liteapi | 🟠 |
| Provider llama a provider | Fallback dentro de gflights | Acople oculto | Mover fallback a la orquestación | 🟠 |
| Capabilities mentirosas | Declaran lo no implementado | Consumidor se rompe | Capabilities = lo que realmente funciona (o `supported` vs `enabled`) | 🟠 |
| Comparaciones inválidas | Monedas mezcladas | "Más barato" incorrecto | Normalización FX obligatoria a moneda de cotización | 🟡 |
| Hoteles lentos/caros al repetir | Sin cache ni timeout | Re-costo + posible cuelgue | Cache TTL + `AbortController` como en vuelos | 🟡 |
| Vacío ambiguo | No se distingue costo vs sin-vuelos | UI/IA malinterpreta | Estado de celda explícito (`uncomputed` ya existe en `discovery.ts`, propagarlo) | 🟡 |
| Doble llamada en cache miss | Sin single-flight | Costo duplicado | Coalescing de promesas en `cache.ts` + tope LRU | 🟡 |

---

## 11. Preparación necesaria para IA (NO implementar aún)

La IA elegirá/explicará sobre datos; necesita **datos confiables, normalizados y con
procedencia**. Qué dejar listo:

**A. Modelo de vuelo canónico y completo (extender `FlightResult`):**
- Agregar: `fareConditions` (cambiable/reembolsable + penalidades), `fareBrand`,
  `baggageDetailed` (cabina/bodega con piezas y peso, semántica única), `validatingCarrier`,
  `layovers[]` (aeropuertos y duración de conexión, explícitos), `lastTicketingDate`.
- Agregar **procedencia** por resultado: `source`, `fetchedAt`, `estimated | confirmed`,
  `sellable | reference`, `currencyNormalizedFrom`. Sin esto la IA no puede razonar sobre
  frescura, confiabilidad ni comparabilidad.

**B. Normalización que hoy falta:**
- **Moneda:** todo a la moneda de cotización vía FX (resuelve P14 y habilita ranking válido).
- **`bags`:** una sola semántica (piezas incluidas), no booleano vs cantidad.
- **Celdas de grilla:** hoy son sintéticas (aerolínea "—", horario `T00:00:00` falso). Para
  "mejores vuelos" (no solo "precio más barato") la grilla necesita, al menos en las celdas
  candidatas, una señal real de vuelo (`score.ts`/`flightQualityOf` ya existe — apoyarse ahí).

**C. Interfaz que la IA debería consumir (envelope uniforme):**
- Un único shape de respuesta `{ query, results[], grid?, perProviderStatus[], meta }` en vez
  de las formas distintas que devuelve hoy cada ruta. Es el "read model" para la IA.

**D. Qué permanece DETERMINÍSTICO (la IA no decide esto):**
- Cálculo de precio/markup, llamadas a proveedores, dedupe, cache, emisión/reserva (Ignav),
  disponibilidad. La IA **no debe** ser fuente de verdad de precio ni de booking.

**E. Qué podría delegarse a IA después:** ranking/selección multi-criterio, explicación de por
qué una opción conviene, armado de narrativa de cotización, sugerencia de fechas.

**F. Contexto que la IA debería recibir:** resultados normalizados + procedencia + política de
la agencia (markup, POS/moneda) + preferencias del cliente (presupuesto, escalas, horarios,
equipaje). Todo ya existe disperso; falta empaquetarlo.

---

## 12. Recomendaciones estructurales

1. **Una capa de orquestación explícita** por encima de los providers, que centralice:
   selección de fuente por capability, política de fallback, timeout, circuit-breaker,
   métricas y cache. Reemplaza las 3 cascadas duplicadas y el fallback escondido de gflights.
2. **Motor único de búsqueda-por-fecha** con "formas" seleccionables (1-D, matrix, mes×noches,
   ±flex), como ya diseñó `PLAN-CALENDARIO.md`. Colapsa los ~8 módulos superpuestos.
3. **Capabilities honestas** (`supported` vs `enabled`), para que la orquestación confíe en el
   contrato.
4. **Modelo de datos con procedencia + normalización de moneda** (base de la IA).
5. **Decisión de deploy antes de la IA:** si va a serverless, externalizar cache (Redis) y
   sidecars; si va a VM/contenedor, documentar el arranque de sidecars como parte del deploy.
6. **Providers como hojas puras** (sin llamar a otros providers).

---

## 13. Priorización de cambios

**🔴 Crítico (piso mínimo, hacer primero):**
- P2 `git init` + commit inicial.
- P1 Desactivar el fallback Apify silencioso (`GFLIGHTS_APIFY_FALLBACK=false`).
- P3 Decidir target de deploy (condiciona el resto).

**🟠 Alto (modularidad + tolerancia a fallos):**
- P4/P5 Orquestador único con breaker+métricas para todas las rutas.
- P7 Fallback fuera del provider. · P8 Capabilities honestas. · P6 Presupuesto/timeout del sweep.

**🟡 Medio (calidad de datos para IA):**
- P14 FX/moneda. · P10 Modelo con procedencia. · P12 Estado de celda. · P11 Cache+timeout hoteles.
- P9 Colapsar motores de fecha (grande; puede ir después del envelope).

**🟢 Bajo (pulido):**
- P15 hotelId. · P16 semántica de bags. · P13 coalescing/tope de cache.

---

## 14. Plan de implementación recomendado

> Nada de esto agrega IA. Deja el piso listo. Sugerido en 3 tandas; cada una es
> independiente y verificable con los 135+ tests + typecheck.

**Tanda 0 — Red de seguridad y sangrado (½ día):**
1. `git init`, commit inicial del estado actual.
2. `GFLIGHTS_APIFY_FALLBACK=false` (o mover Apify a opt-in por búsqueda). Verificar que una
   búsqueda de referencia con gflights walled ahora vuelve rápido y sin costo.
3. Decidir y anotar el target de deploy (VM con sidecars vs serverless). Documentarlo.

**Tanda 1 — Resiliencia y modularidad (1–1.5 días):**
4. Extraer `dateSearchOrchestrator` y hacer que calendar/matrix/discovery lo usen (cierra P4,
   P5). Aplicar breaker+métricas+timeout unificado a TODAS las rutas.
5. Sacar el fallback Apify de dentro de gflights → a la orquestación (P7).
6. Capabilities honestas (P8) + presupuesto/timeout corto para itamx sweep (P6).
7. Hoteles: cache TTL + `AbortController` (P11).

**Tanda 2 — Datos IA-ready (1–1.5 días, SIN IA):**
8. Extender `FlightResult` con procedencia + condiciones de tarifa + bags unificado (P10, P16).
9. Normalización FX a moneda de cotización (P14).
10. Envelope de resultado uniforme entre rutas (base del read model de IA).
11. Propagar estado de celda `priced | empty | uncomputed` a la UI (P12).

**Después (fase IA, fuera de esta sesión):** motor único de fecha (P9, ya planificado) y la
capa de IA que rankea/explica sobre el envelope normalizado.

---

### Nota final
No inventé problemas: cada hallazgo cita archivo/línea o una prueba en vivo de esta sesión.
Donde una solución actual funciona (fan-out paralelo, separación reservable/referencia,
agregador con breaker) lo dije y recomiendo **no** tocarla. Las contradicciones con la
documentación existente no aparecieron: este informe **extiende** a
`AUDITORIA-CALENDARIO-MATRIX.md`/`PLAN-CALENDARIO.md` hacia el resto del sistema (latencia,
proveedores, robustez, deploy y datos IA-ready). Ninguna IA se agregó ni se recomienda agregar
todavía.
