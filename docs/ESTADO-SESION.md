# Estado del Cotizador — cierre de sesión (2026-08-22)

> Snapshot de estado, progreso, pendientes, notas y consideraciones. Complementa
> [PLAN-mejora-busqueda-proveedores.md](PLAN-mejora-busqueda-proveedores.md).

## 1. Estado actual (qué funciona)

**Vuelos (multi-proveedor):**
- **Ignav** — única fuente RESERVABLE (con markup y links de reserva on-demand). Eje del negocio.
- **itamx (ITA Matrix)** — precio de REFERENCIA. **Funciona** (validado en vivo: EZE→MIA
  US$370.53 con salesCity=NYC). Lento (~36 s por búsqueda), opt-in por checkbox.
- **gflights (`fli`, Google Flights API interna)** — referencia gratis. **Actualmente
  BLOQUEADO** por el muro anti-bot de Google (ver §5). Con fallback a Apify.
- **Apify** — scraper pago de Google Flights, **fallback** de gflights (token real cargado).
- **liteapi** — vuelos reservables (alta pendiente / uso limitado).

**Hoteles:** LiteAPI (búsqueda + markup propio de la agencia). Cotización en USD.

**Resiliencia/observabilidad:** circuit-breaker, timeouts por proveedor, métricas/semáforo,
panel `/configuracion` (markup, POS, TTL, on/off por proveedor).

## 2. Progreso de esta sesión (todo con typecheck limpio + 109 tests verdes)

1. **Calendario de precios** rediseñado a grilla mensual estilo Google Flights
   (`FlightCalendar.tsx`, clases `.cal-*`).
2. **Date-picker propio** (`DateField.tsx`) reemplazando los `<input type="date">` nativos
   (popover con navegación de mes, min ida≥hoy / vuelta≥ida, clases `.dp-*`).
3. **POS/regiones unificado** (`src/lib/flights/pos.ts`): el selector de `market` maneja el POS
   de los 3 proveedores (Ignav=market, gflights=country=market, itamx=salesCity derivado del
   market). Arregla el bug del ~US$100 de más (itamx cotizaba en POS local). **Validado en vivo.**
4. **`scripts/dev-all.mjs`** levanta AMBOS sidecars (itamx :8790 + gflights :8791) sin pisar
   `FLIGHTS_PROVIDERS`.
5. **Matriz ida×vuelta real** (grid 2-D): endpoint `POST /matrix` en el sidecar gflights;
   `src/lib/flights/matrix.ts` (helpers puros); `providers/gflightsMatrix.ts`; ruta
   `/api/flights/matrix`; componente `FlightMatrix.tsx` (clases `.mx-*`). Modo Calendario +
   ida y vuelta → matriz; solo ida → calendario 1-D.
6. **Fallback gflights → Apify** (`gflights.ts` + flag `GFLIGHTS_APIFY_FALLBACK`): cuando fli
   viene vacío o el sidecar falla, cae a Apify (best-effort, solo si Apify usable).

## 3. Pendientes

**Verificación en vivo (bloqueada por externos):**
- Matriz + gflights con datos reales: depende de que `fli` afloje el muro, o de Apify real (ya
  con token) tomando el relevo.
- Reiniciar el sidecar gflights para que tome `/matrix` (si da 404, es sidecar viejo).

**Features del plan aún no hechas:**
- **Filtros profesionales** (#3 del pedido original): horarios de salida/llegada, duración máx,
  alianzas, equipaje, tramo de vuelta, reservable/referencia. NO empezado.
- **Refactors de piso**: modelo de filtros unificado (hoy `filter.ts` client-side y `request.ts`
  desconectados), `CalendarModel` desacoplado de la UI, contrato de "capacidades por proveedor"
  (matrix/priceGraph/bookingLinks) para enchufar fuentes sin tocar componentes.

**Roadmap más allá (investigado, no hecho):**
- Prebook/book de hoteles (LiteAPI `post_rates_prebook`: congela tarifa + precio final).
- Duffel como 2ª fuente reservable (plan B de Ignav).
- gflights-rs (Rust) si el muro de fli es crónico (proxy + rotación UA + rate-limit).
- LiteAPI flights matrix nativa ida×vuelta (necesita "matrix enablement", da 403 por defecto).
- FX para comparar mercados en una sola moneda.
- Export del presupuesto a PDF (FUERA de alcance hasta pedido explícito).
- Ignav a producción (IGNAV_ENV + key cuando aprueben).

**Bug preexistente abierto:** claves React duplicadas `liteapi-` en `HotelResults.tsx:164`
(`key={r.id}` con ids repetidos de LiteAPI).

## 4. Notas operativas

- **NO correr dos dev servers en la misma carpeta** (corrompe `.next` → ENOENT `page.js`). Ya
  pasó esta sesión. Fix: `rm -rf .next && npm run dev:all`.
- Los sidecars Python (uvicorn) **NO recargan solos**: tras cambiar `main.py` hay que
  reiniciarlos (si `/matrix` da 404, es una instancia vieja).
- `npm run dev:all` es la forma correcta de levantar todo (Next + itamx + gflights).

## 5. Consideración importante — muro anti-bot de `fli`

`fli` hoy devuelve None/vacío para TODO (búsqueda, calendario, matriz). NO es bug de código:
Google responde 200 pero con payload RPC nulo (~96 bytes: `["wrb.fr",null,...,[13]]`) →
`parse_first_wrb_payload` da None. Es el muro anti-bot/consent que anota el plan (fli usa
curl_cffi impersonate=chrome, sin proxy/cookies). Puede ser throttle transitorio (esta sesión
hizo muchas requests) o bloqueo de IP. Afecta SOLO gflights, no Ignav ni itamx (fuentes
distintas). Mitigación cableada: **fallback a Apify** (token real cargado). Si el muro es
crónico, la solución robusta es gflights-rs (anti-bot de fábrica).

## 6. Config de runtime (.env.local, gitignoreado)

- Ignav sandbox real, LiteAPI producción real, DEFAULT_MARKET=US / USD.
- `FLIGHTS_PROVIDERS=ignav,liteapi,gflights` (itamx se agrega por checkbox).
- **Apify: token real cargado, `APIFY_USE_MOCK=false`, `GFLIGHTS_APIFY_FALLBACK=true`.**

## 7. Sesión 2026-08-23 — Auditoría + rediseño de búsqueda de fechas (Fase 1 + Fase 2)

Auditoría completa en `~/.claude/plans/auditor-a-y-redise-o-fluttering-possum.md`. Diagnóstico
del síntoma "la matriz ±1/2 días busca pero no muestra": la ruta `/api/flights/matrix` dependía
SOLO de gflights (caído por anti-bot), sin fallback, y el `±días` del form no llegaba a la matriz.

**Novedad de proveedores:** LiteAPI habilitó vuelos reservables completos, PERO el *matrix* sigue
siendo un add-on aparte: `searchFlightsMatrix` devuelve **403 "Flights matrix API access is not
enabled"** (verificado en vivo). Endpoint real confirmado en docs: `POST /flights/rates/matrix`
(`legs`+`flexDays` 1-3; respuesta `{data:[{cells:[{outboundDate,returnDate,price,currency}],...}]}`).
Pendiente operativo: **pedir "matrix enablement" a soporte de LiteAPI**.

**Fase 1 — HECHA (typecheck limpio, 120 tests):** cascada en `/api/flights/matrix` para que NUNCA
vuelva vacía en silencio:
1) `providers/liteApiMatrix.ts` (LiteAPI matrix nativo, primario cuando habiliten; hoy 403 → cae),
2) `providers/gflightsMatrix.ts` (a veces walled → cae),
3) `matrixFanout.ts` (fan-out reservable Ignav, capeado 30 pares centrados — GARANTIZA precios hoy).
Respuesta lleva `source`; `FlightMatrix.tsx`/`FlightCalendar.tsx` avisan la fuente (honestidad).
`SearchForm` pasa la ventana a la matriz. Fix key duplicada `liteapi-` en `HotelResults.tsx`.

**Fase 2 — HECHA (typecheck limpio, 131 tests):** modelo de DESCUBRIMIENTO por DURACIÓN, el caso
real confirmado (ida×vuelta con rango de noches). Átomo: `(salida ∈ ventana) × (noches ∈ rango)`,
vuelta = salida + noches. Piezas:
- `src/lib/flights/discovery.ts`: tipos `DiscoveryGrid`/`DiscoveryCell` + helpers puros
  (`buildDepartureWindow`, `buildNightsRange`, `assembleDiscoveryGrid`, `centeredDurationPairs`) +
  `fillDiscoveryGrid(searcher, params, depFlex, nightsFlex, cap=40)` (fan-out Ignav, testeable).
- `POST /api/flights/discovery` (Ignav cacheado, `source:"ignav"`).
- `src/components/DiscoveryGrid.tsx`: grilla filas=salida, columnas=noches, heatmap, más barata
  resaltada, etiqueta de fuente. Click → búsqueda real de esa combinación.
- `SearchForm`: en Calendario + ida y vuelta, controles **± días salida** (`depFlex` 0-5) y
  **± noches** (`nightsFlex` 0-4). `page.tsx`: Calendario+roundtrip → discovery (reemplaza la
  matriz date×date en la UI; el endpoint/componente `matrix` quedan en el repo, sin cablear, para
  re-exponer con un toggle si se quiere).

**Importante — hoy la exploración es fan-out Ignav (PAGO, capeado).** Sigue siendo el "loop pago"
que el rediseño quiere evitar; es lo único que funciona con LiteAPI matrix en 403 y gflights walled.
Cuando habiliten LiteAPI matrix (o se destrabe gflights), se suma un relleno NATIVO reproyectado a
duración (Fase 3/4) y baja el costo. `discovery.ts` y la cascada de la matriz ya dejan el hueco.

**Fase 3 — HECHA (typecheck limpio, 135 tests). Prioridad: calidad/cobertura (no reducir llamadas).**
Los "3 movimientos" del análisis:
- **Contrato de capacidades por proveedor:** `FlightCapabilities` en `types.ts` (`priceCalendar`,
  `nativeMatrix`, `reservableSearch`, `bookingLinks`) declarado en los 5 providers (ignav, liteapi,
  gflights, itamx, apify). Las rutas de calendario/descubrimiento eligen fuente **por capacidad**,
  no por `if id===`. Se expone en `GET /api/flights/providers` (para el panel).
- **Movimiento 1 — LiteAPI enchufado al calendario y al descubrimiento (funciona HOY):**
  - Calendario 1-D (`/api/flights/calendar`): cascada ahora gflights → **LiteAPI** (loop reservable
    por día) → itamx → Ignav. Antes LiteAPI ni participaba.
  - Descubrimiento (`/api/flights/discovery`): fan-out **MERGE** sobre los reservables con capacidad
    (`Ignav + LiteAPI`), tomando el **más barato por celda** (calidad: mejor precio real). `source`
    combinado ("ignav+liteapi").
- **Movimiento 2 — reproyección de matriz nativa a duración:** `matrixToDurationRows()` en
  `discovery.ts` (celda ida×vuelta → salida×noches). El discovery route intenta PRIMERO matriz
  nativa (LiteAPI matrix → gflights) reproyectada; hoy caen (403/walled) → fan-out merge. Queda
  activo automáticamente al habilitar el add-on.
- **Movimiento 3 (calidad, sin recorte de costo):** la grilla se arma con fuentes **reservables**
  (precio vendible con margen), y el click sigue confirmando con búsqueda real. El recorte de costo
  (top-K / precálculo barato) queda para cuando se priorice reducir llamadas (pedido de la usuaria:
  "por ahora no reducir llamadas").

`fillDiscoveryGrid` ahora acepta **varios searchers** y fusiona cheapest-por-celda. Tests nuevos:
`matrixToDurationRows`, merge multi-searcher, `baseNightsOf` (135 total).

**OJO costo (sin cambios):** hoy calendario+descubrimiento hacen loops reservables (LiteAPI/Ignav) —
más llamadas pero mejor calidad. Al habilitar LiteAPI matrix, la reproyección nativa reemplaza el
fan-out (1 llamada). Acción pendiente: pedir "matrix enablement" a LiteAPI.

**Próximo (Fase 4/5):** eficiencia (precálculo barato + confirmar solo top-K), esquema común con
timestamp/estimado-vs-confirmado, reglas de comparabilidad, scoring.
