# Plan — Piso técnico Pre-IA v2 (consolidado, listo para ejecutar en otra sesión)

> **Estado:** planificado, NADA ejecutado (salvo prep de credenciales y docs). Consolida las 4
> sesiones previas: auditoría + investigación Google Flights + descubrimiento del calendario
> nativo de ITA. Deja todo listo para arrancar en frío en otra sesión.
> **Regla:** primero dejar el sistema **estable → rápido → modular → tolerante a fallos →
> multi-proveedor → IA-ready**. **NO agregar IA todavía.**
> **Deploy:** sin decidir (punto abierto en Tanda 0).

---

## Contexto (por qué este plan)

Cotizador interno (Next.js 15 + React 19 + TS, vuelos+hoteles con markup) a punto de sumar una
capa de IA. Antes hay que consolidar el "piso". La auditoría (`AUDITORIA-TECNICA-PRE-IA.md`)
detectó los problemas; estas sesiones sumaron descubrimientos que **cambian decisiones clave**:

1. **GFLIGHTS tapiado por el muro anti-bot de Google (confirmado en vivo).** No es bug: `fli`
   devuelve vacío para todas las rutas. El muro es **por IP**, no por la librería → cambiar de
   librería no lo resuelve.
2. **El fallback a Apify está oculto dentro del provider y es síncrono/pago** → causa central de
   la "latencia alta" percibida + costo invisible.
3. **ITA Matrix SÍ tiene calendario de mes nativo** (descubierto inspeccionando su web): el
   `summarizer:"calendar"` sobre el MISMO `POST /v1/search` que itamx ya usa, con
   `startDate/endDate` (mes) + `layover:{min,max}` (duración/mes×noches). **1 llamada, gratis,
   sin muro, sin login.** Receta completa en `PLAN-ITA-CALENDAR-NATIVO.md`.
4. **Google Flights — fuente:** no hay API oficial. Amadeus Self-Service se decomisionó
   (17-jul-2026). FlyStack es tracking, no tarifas → descartados. La vía confiable es el
   **Híbrido (Opción C)**: `fast-flights`+proxy primario y **SearchApi como fallback**, más
   **Travelpayouts** como fuente de calendario/precios gratis (cache).

**Resultado buscado:** calendario rápido y confiable por **ITA nativo** (sin depender de Google);
Google Flights confiable para búsqueda/comparación vía híbrido; y el resto del piso (git,
resiliencia unificada, datos IA-ready) cerrado.

---

## Credenciales (ya preparadas)

`SEARCHAPI_KEY` y `TRAVELPAYOUTS_TOKEN` **ya están cargadas en `.env.local`** (gitignoreado) al
cierre de esta sesión, con `*_USE_MOCK` comentado para activar cuando se cablee. **Nunca** poner
sus valores en el repo, en este doc, en logs/URL ni en graphify. Al ejecutar, agregar los nombres
(sin valor) a `.env.example` con un comentario, como el resto. El código las lee con `str()` de
`src/lib/config.ts`.

---

## Orden de ejecución recomendado (por eficiencia/impacto)

1. **Tanda 0 — Piso mínimo** (minutos; desbloquea todo).
2. **ITA calendario nativo** (mayor ganancia de latencia, ya descubierto, gratis).
3. **Google Flights — Híbrido (Opción C) + Travelpayouts.**
4. **Estructural: orquestador único + datos IA-ready + adaptar la auditoría.**
5. **graphify** (indexar los docs de estas sesiones).

Razón: Tanda 0 son cambios de minutos que cortan el sangrado (Apify) y ponen red de seguridad
(git). ITA nativo es el mayor impacto ya listo. GF híbrido depende de keys ya provistas. Lo
estructural es más largo y se apoya en lo anterior.

---

## Tanda 0 — Piso mínimo (rápido, primero)

- **Git:** `git init` + commit inicial (`.gitignore` ya existe). Red de seguridad para los
  refactors siguientes.
- **Cortar el sangrado de Apify:** `GFLIGHTS_APIFY_FALLBACK=false` en `.env.local` (+ default
  seguro en `src/lib/config.ts` si se quiere blindar). Verificar que una búsqueda de referencia
  con gflights walled vuelve rápido y sin llamar a Apify.
- **Deploy — DECISIÓN ABIERTA (pendiente de la usuaria):** hoy atado a la máquina de dev
  (sidecars Python en `localhost`, cache/métricas en memoria por proceso).
  - **VM/máquina propia** → funciona tal cual.
  - **Serverless (Vercel)** → externalizar: sidecars como servicio de larga vida + cache/métricas
    a Redis. Workstream aparte, no bloquea Tandas 1–3.
  - Asunción por defecto mientras no se decida: **VM**.

**Archivos:** `.env.local`, `.env.example`, `src/lib/config.ts` (opcional).

---

## Tanda 1 — ITA calendario nativo (los 2 pendientes de ITA)

Referencia completa: `PLAN-ITA-CALENDAR-NATIVO.md`.

### 1.B — `/calendar-native` (prioritario) — 1 llamada = mes×noches
1. **Confirmar la RESPUESTA** (único dato que falta): script mínimo que arma el body con
   `summarizers:["calendar","overnightFlightsCalendar",...]`, `summarizerSet:"calendarRoundTrip"`,
   `inputs:{ slices, startDate, endDate, layover:{min,max}, pax, cabin, ... }` y hace el POST a
   `content-alkalimatrix-pa.googleapis.com/batch` (reusando el multipart de `itamx/client.py`).
   Volcar el JSON del summarizer `calendar` para definir el parser. Verificar `currency`/`salesCity`.
2. **Variantes:** `layover.min ≠ max` (rango de noches en 1 call), `calendarOneWay` (solo ida),
   efecto de `salesCity`/`currency` en el POS. **Medir latencia** para 30/60 días.
3. **Implementar** `POST /calendar-native` en `services/itamx-sidecar/main.py` (request crudo con
   `_multipart_request`/`_post_batch`, o método `search_calendar` en un fork del `MatrixClient`).
   Mapear `nightsMin/nightsMax → layover`, `startDate/endDate → ventana`, forzar `currency`/`sales_city`.
   Parsear a `DiscoveryPriceRow`.
4. **Cablear en TS:** helper `providers/itamxCalendarNative.ts` (o método en `itamxCalendar.ts`) con
   la MISMA interfaz de hoy. En `discovery/route.ts` (modo mes) y `calendar/route.ts`, preferir el
   sweep **nativo** (1 llamada) por sobre el loop, dentro de la cascada por capacidad. Dejar el loop
   viejo como fallback. Cache TTL referencia (`agency.cacheTtlMs * 3`).
5. **(Opcional) Precálculo + cache** de rutas top (cron) para UX instantánea.

### 1.A — `dateModifier ±2` (refine fino) — casi obsoleto pero pedido
- Modo fecha exacta con `flex_minus/flex_plus` (tope ±2, ya verificado): matriz 5×5 ida×vuelta en
  1 llamada para refine puntual. `build_trip_slices` ya soporta `flex`. Bajo esfuerzo.

**Archivos:** `services/itamx-sidecar/main.py`, `src/lib/flights/providers/itamxCalendar.ts`,
`src/app/api/flights/{discovery,calendar}/route.ts`.
**Reutilizar:** `itamx/client.py` (multipart + key pública), `DiscoveryPriceRow`,
`assembleDiscoveryGrid`, `findFlightCalendar`, cascada por `capabilities`.

---

## Tanda 2 — Google Flights: Híbrido (Opción C) ⭐⭐ + Travelpayouts

**Diseño:** `fast-flights`+proxy primario; **SearchApi como fallback** cuando el primario viene
vacío (muro). Latencia: seg (feliz) / ~3 s (fallback). Costo: mínimo (solo se paga el fallback).
Calendario/insights: vía SearchApi y/o Travelpayouts.

1. **Provider `searchapi`** (referencia de Google Flights, sin muro):
   - `searchApiConfig()` en `src/lib/config.ts` → `{ key: str("SEARCHAPI_KEY"), useMock }`.
   - `src/lib/flights/providers/searchapi.ts`: llama a la Google Flights API de SearchApi, normaliza a
     `FlightResult` (bookable=false). Round-trip = 2 llamadas (departure_token). `capabilities` reales.
   - Registrar en `registry.ts`.
2. **Travelpayouts** (calendario/precios gratis, cache):
   - `travelpayoutsConfig()` en config; `providers/travelpayouts.ts` → `/v1/prices/calendar` (mes,
     300 RPM). Datos cacheados 7d → "forma del mes"; precio exacto se confirma en el click.
3. **Primario GF:** mantener el sidecar `gflights` best-effort y **sacar el fallback Apify de
   adentro del provider** (→ orquestación, apuntando a `searchapi`, no a Apify). Swap `fli →
   fast-flights` solo junto con proxy. Nota: `fast-flights` **no tiene calendario** → el calendario
   sale de ITA nativo / Travelpayouts / SearchApi.
4. **Política del híbrido en la orquestación:** primario GF → si vacío → `searchapi`. Explícito y
   configurable.

**Archivos:** `src/lib/config.ts`, `src/lib/flights/providers/{searchapi,travelpayouts}.ts` (nuevos),
`registry.ts`, `.env.local`/`.env.example`.
**Reutilizar:** patrón de `liteapi.ts`/`apify.ts`, `applyFlightPricing`, `FlightResult`/`FlightProvider`,
`aggregateSearcher`.

---

## Tanda 3 — Estructural + adaptar la auditoría

1. **Orquestador único de búsqueda-por-fecha** (cierra P4/P5): capa que recibe la "forma"
   (1-D/matrix/mes×noches/±flex) + fuentes por `capability` y aplica timeout + circuit-breaker +
   métricas + cache (como `aggregate.ts`) para TODAS las rutas (hoy reimplementan cascada con
   `catch {}` silencioso).
2. **Providers como hojas** (P7): sacar el fallback de dentro de `gflights.ts`.
3. **Capabilities honestas** (P8): `liteapi` declara `bookingLinks`/`nativeMatrix` que no cumple.
4. **Datos IA-ready:** extender `FlightResult` con procedencia (`source`, `fetchedAt`,
   `estimated|confirmed`, `sellable|reference`), condiciones de tarifa, `bags` semántica única;
   normalización **FX**; envelope de respuesta uniforme entre rutas.
5. **Hoteles:** cache TTL + `AbortController` en `src/lib/hotels/client.ts` (hoy sin ninguno).
6. **Adaptar `AUDITORIA-TECNICA-PRE-IA.md`:**
   - **GFLIGHTS (§5/13):** reemplazar "walled → Apify" por **Híbrido fast-flights+SearchApi**,
     Apify fuera; aclarar que el muro es por IP (proxy/API).
   - **ITA (§7):** corregir "±2 / sin calendario" → **ITA tiene calendario de mes nativo**
     (`summarizer:"calendar"`); el ±2 es solo del modo exacto. Linkear `PLAN-ITA-CALENDAR-NATIVO.md`.
   - **IA-ready (§11):** sumar SearchApi/Travelpayouts/ITA-nativo como fuentes normalizadas con procedencia.

**Archivos:** `src/lib/flights/aggregate.ts`, las 3 rutas de fecha, `src/lib/flights/types.ts`,
`src/lib/hotels/client.ts`, `AUDITORIA-TECNICA-PRE-IA.md`.

---

## Tanda 4 — graphify

Correr `/graphify` alimentando: `AUDITORIA-TECNICA-PRE-IA.md`, `PLAN-ITA-CALENDAR-NATIVO.md`, este
plan, `PLAN-CALENDARIO.md`, `docs/ESTADO-SESION.md`; + hallazgos núcleo: (a) gflights walled = muro
por IP; (b) Apify síncrono = latencia; (c) ITA calendario nativo (`summarizer:"calendar"`); (d) GF
= híbrido fast-flights+SearchApi + Travelpayouts; (e) Amadeus SS decomisionado / FlyStack = tracking.
> Nota: la 1ª pasada de graphify de esta sesión ya se corrió (ver `graphify-out/`).

---

## Verificación (end-to-end)

- **Typecheck + tests:** `npm run test` (135+ vitest) + typecheck limpios tras cada tanda.
- **ITA nativo:** `npm run dev:all`, POST `/calendar-native` (EZE→MIA, 30 días, noches 7–10) →
  grilla mes×noches en **1 llamada**; medir latencia vs. loop viejo. UI: modo Calendario + ida/vuelta.
- **GF híbrido:** con `SEARCHAPI_KEY`, forzar primario vacío → cae a `searchapi`, resultados
  normalizados; verificar que **no** se llama a Apify.
- **Travelpayouts:** `GET /v1/prices/calendar` con `TRAVELPAYOUTS_TOKEN` → mes de precios.
- **Piso:** `git log` con commit inicial; referencia gflights walled vuelve rápido y sin costo.
- **Preview:** Browser pane (`preview_start`) para validar UI del calendario; screenshot como prueba.

---

## Archivos críticos

- **Config/keys:** `src/lib/config.ts`, `.env.local`, `.env.example`.
- **ITA nativo:** `services/itamx-sidecar/main.py`, `src/lib/flights/providers/itamxCalendar.ts`,
  `src/app/api/flights/{discovery,calendar}/route.ts`; ref `itamx/client.py` (venv).
- **GF híbrido:** `src/lib/flights/providers/{searchapi,travelpayouts}.ts` (nuevos), `registry.ts`,
  `gflights.ts` (sacar fallback).
- **Estructural:** `src/lib/flights/aggregate.ts`, `src/lib/flights/types.ts`, `src/lib/hotels/client.ts`,
  `AUDITORIA-TECNICA-PRE-IA.md`.
- **Docs de contexto (leer al arrancar):** `AUDITORIA-TECNICA-PRE-IA.md`, `PLAN-ITA-CALENDAR-NATIVO.md`,
  `PLAN-CALENDARIO.md`, `docs/ESTADO-SESION.md`.

## Fuera de alcance
- IA (todavía no). Export a PDF. Prebook/book real de hoteles. gflights-rs / infra anti-bot pesada
  (solo si a futuro se prioriza GF gratis confiable).
