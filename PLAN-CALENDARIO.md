# Plan — Refactor del Calendario de vuelos (motor único, forma mes×noches primero)

> Deriva de `AUDITORIA-CALENDARIO-MATRIX.md` (secciones 7/9/10). Alcance de esta sesión:
> **solo calendario**. La IA **no se implementa**: solo condiciona el diseño (dejar "ganchos").
> Fuera de alcance: hoteles, export PDF, la búsqueda combinada normal (`/api/flights`).

## Norte

Un **motor de descubrimiento único** con **formas seleccionables** encima. Empezamos por la forma
que más mueve la aguja de "menor precio": **mes completo × rango de noches (estilo ITA)**, nativo-first.
El modo `±flex` actual no se tira: queda como preset "afinar" + red de seguridad.

Objetivo medible de la Fase 1: que buscar "EZE→MIA, octubre, 7‑10 noches" muestre los mínimos del
**mes entero** (hoy el mínimo del mes queda fuera de la ventana ±3/±5 por diseño).

---

## Catálogo de formas (modos de búsqueda del calendario)

Todos los modos se **conservan**. El "multisistema" = **un motor** con estas formas como **presets
seleccionables** (el vendedor —o a futuro la IA— elige cuál). Ninguno se borra.

| Forma (modo) | Qué pregunta responde | Ruta / componente | Estado en el plan |
|---|---|---|---|
| **1. Tira 1‑D (solo ida)** | "¿Qué día de ida es más barato?" | `/api/flights/calendar` · `FlightCalendar` | Ya existe · se mantiene · se le suma señal de vuelo (Fase 2) y multifuente (Fase 3) |
| **2. Vecindad ±flex (ida y vuelta)** | "Tengo fechas casi fijas, muevo ±3 días / ±2 noches" | `/api/flights/discovery` (actual) · `DiscoveryGrid` | Pasa a **preset "Afinar"** + red de seguridad · se mantiene siempre |
| **3. Mes × noches (ITA)** ⭐ | "Salgo en tal mes y me quedo 7‑10 noches, ¿lo mejor?" | `/api/flights/discovery` (ampliado) · `DiscoveryGrid` mensual | **NUEVO — Fase 1** (forma primaria) |
| **4. Matriz ida×vuelta** | "¿Qué combinación exacta ida/vuelta es más barata?" | `/api/flights/matrix` · `FlightMatrix` (hoy huérfano) | **Reconectar como preset — Fase 4** |

**Dos ejes que NO se confunden:**
- **Forma** = cómo se generan y dibujan los casilleros (las 4 de arriba). Se elige una por búsqueda.
- **Multifuente** = de dónde sale el precio de cada casillero (varias fuentes + verificación vendible).
  Es **transversal**: alimenta las 4 formas por igual (Fase 3). No es un modo aparte.

---

## Decisiones tomadas (de la usuaria)

1. **Arranque:** forma mes×noches (ITA) primero.
2. **IA:** fuera de alcance; solo diseñar el motor "IA-ready" (parámetros + scoring como config).
3. **Matriz ida×vuelta huérfana:** sumarla como forma/preset (no borrar) — Fase 4.

---

## Fase 1 — Forma "mes × noches" nativo-first  ⭐ (el cambio de mayor impacto)

**Meta:** `/discovery` explora una ventana de salida hacia adelante de hasta ~30‑60 días × un rango de
noches **explícito** (min‑max), llenada por el motor **nativo** (barato) sin barrer el mes con fan-out.

### 1.1 Modelo de datos (dominio, IA-ready)
- **`src/lib/flights/discovery.ts`**
  - Agregar `buildDepartureRange(start, days, notBefore?)` → ventana **hacia adelante** `[start .. start+days-1]`, descartando pasado. (Conservar `buildDepartureWindow ±flex` para el preset "afinar".)
  - Agregar `buildNightsRangeExplicit(min, max)` → rango min‑max. (Conservar `buildNightsRange ±flex`.)
  - Definir ya los campos **opcionales** de `DiscoveryCell` que poblará la Fase 2 (`stops?`, `durationMinutes?`, `overnight?`, `selfTransfer?`, `priceSellable?`, `source?`). Se dejan `undefined` en Fase 1 → evita retrabajo de tipos.
  - `assembleDiscoveryGrid` no cambia (ya es genérico sobre `departureDates × nightsOptions`).

### 1.2 Motor nativo que barre el mes
- **`src/lib/flights/providers/gflightsMatrix.ts`** (o nuevo `gflightsDurationSweep.ts`)
  - Nueva función que reciba **ventana de salida completa + noches min‑max** y arme `outboundDates` (mes) y `returnDates` (mes + cada n). El sidecar `/matrix` ya agrupa por estadía → noches {7,8,9,10} = **4 llamadas** que cubren todo el mes (no 120). Reusar `matrixToDurationRows` para reproyectar a `(salida, noches)`.
  - Verificar que `services/gflights-sidecar/main.py:matrix()` tolera ventanas grandes (hoy `out_min..out_max`; ok). Sin cambios de sidecar esperados; confirmar en pruebas.
- **itamx / liteapi**: dejar el gancho para sumarlos como fuentes nativas del sweep en Fase 3 (no bloquean Fase 1).

### 1.3 Ruta
- **`src/app/api/flights/discovery/route.ts`**
  - Extender `bodySchema`: `startDate?` (default `departureDate`), `windowDays` (≤~60), `nightsMin`, `nightsMax`. `returnDate` pasa a **opcional** (si viene, prellena `nightsMin/Max`).
  - Back-compat: si llegan `depFlex/nightsFlex` (preset "afinar"), mantener el camino actual.
  - Cascada nueva: **nativo sweep cubre el mes** → si hay precios, responder. Si no, fan-out reservable **solo top‑K** (no barrer el mes). El top‑K completo llega en Fase 3; en Fase 1 basta con nativo + fallback acotado.

### 1.4 UI
- **`src/components/SearchForm.tsx`**
  - Modo primario ida/vuelta: reemplazar `± días salida` / `± noches` por **"Ventana de salida (días)"** + **"Noches: min–max"**; fecha de vuelta **opcional**. Mantener `±flex` como preset secundario "Afinar fechas".
  - Actualizar el texto explicativo (hoy describe ±flex).
- **`src/components/DiscoveryGrid.tsx`**
  - Rediseño a escala mensual (calendario de salidas + noches como columnas/popup, estilo ITA). Scroll horizontal por semanas. Resaltar el mínimo del mes.
- **`src/app/page.tsx`**
  - Enviar los nuevos params al endpoint.

### 1.5 Tests
- `discovery.test.ts`: casos de `buildDepartureRange` (mes, corte de pasado) y `buildNightsRangeExplicit`.
- Mantener verdes `matrix.test.ts`, `matrixFanout.test.ts`, `calendar.test.ts`.

### 1.6 Criterio de aceptación Fase 1
- Búsqueda "mes + 7‑10 noches" devuelve celdas de **todo el mes** con ≤ ~5 llamadas nativas.
- El mínimo global del mes aparece resaltado (verificable contra ITA en las capturas: 622 en oct 12/13/26).
- El preset "Afinar (±flex)" sigue funcionando igual que hoy.

---

## Fase 2 — Señal de vuelo por celda + scoring (para que exista "mejores vuelos")

- Poblar los campos opcionales de la celda: `stops`, `durationMinutes`, `overnight`, `selfTransfer`.
  - `itamx /calendar` ya devuelve `carrier`; el resto sale de la verificación reservable (Ignav) por celda.
  - `overnight` = detectar vuelo nocturno (como el ícono luna de ITA).
- **Nuevo** `src/lib/flights/score.ts`: `score = precio + w_escala·escalas + w_dur·exceso + w_self + w_overnight`, pesos en config.
- UI: badges por celda (directo/escalas/luna/autoconexión) + **doble resaltado** ("mejor precio" y "mejor vuelo").
- Resuelve **CH‑1** y **CH‑8** de la auditoría.

---

## Fase 3 — Resolvedor multi-fuente por celda + top‑K vendible + moneda

- Generalizar el merge con **provenance a nivel celda** (`source` por celda, no por grilla).
- **Normalización de moneda** obligatoria antes de todo `min()` (resuelve **CH‑3**).
- **Dos capas**: mapa nativo del mes (referencia, barato) → verificar **top‑K** celdas más baratas con Ignav para **precio vendible real + calidad** (resuelve **CH‑2**; controla costo con caché + presupuesto).
- Distinguir 3 estados de celda: `con-precio` / `no-calculada` / `sin-resultados` (resuelve **CH‑5/CH‑6**).

---

## Fase 4 — Matriz ida×vuelta como preset

- Reconectar `src/components/FlightMatrix.tsx` + `/api/flights/matrix` como una **forma seleccionable** del motor (selector de forma en la UI), alimentada por el mismo resolvedor.
- Bajo esfuerzo: el código y los tests ya existen; falta el selector de forma y el cableado en `page.tsx`.

---

## Transversal — "IA-ready" (diseño, NO implementación)

- Modelar la **intención → forma** como un objeto de config explícito (origen/destino, salida=fecha/ventana/mes, vuelta=fecha/noches, pesos de scoring, presupuesto). Un futuro selector-IA solo lo rellena.
- Pesos de score en config. Documentar la costura donde entraría la IA. **Sin código de IA en esta sesión.**

---

## Orden de ejecución y estado

| Fase | Qué | Prioridad | Estado |
|---|---|:---:|:---:|
| 1 | Forma mes×noches nativo-first | ⭐ ahora | ✅ **HECHA** (lib+provider+ruta+UI · 143 tests verdes · UI verificada) |
| 2 | Señal de vuelo + scoring | alta | ✅ **HECHA** (score.ts + calidad por celda + doble resaltado · 156 tests · UI OK) |
| 3 | Multi-fuente celda + top‑K + moneda | alta | ✅ **HECHA** (top‑K vendible + provenance celda + normalización moneda + 3 estados · 161 tests) |
| 4 | Matriz ida×vuelta como preset | media | ✅ **HECHA** (calMode "matrix" → /api/flights/matrix + FlightMatrix reconectado · UI verificada) |
| — | Ganchos IA-ready (diseño) | transversal | ⬜ |

## Riesgos / notas
- **Nativo puede caerse** (anti-bot gflights): fallback a `±flex` con Ignav (barrer el mes con Ignav es caro → degradar, no barrer).
- **Densidad visual** 30×4: requiere rediseño de `DiscoveryGrid` (no escala como la grilla de vecindad actual).
- **Referencia vs vendible**: el mapa del mes es referencia hasta la Fase 3 (top‑K). Marcarlo claro en la UI.
- Mantener back-compat del preset `±flex` en todas las fases.

---

## Registro de implementación — Fase 1 (hecha)

Archivos tocados:
- `src/lib/flights/discovery.ts` — `buildDepartureRange` (ventana hacia adelante), `buildNightsRangeExplicit` (rango 7-10), campos opcionales IA-ready en `DiscoveryCell` (stops/durationMinutes/overnight/selfTransfer/priceSellable/source), `fillDiscoveryGridAxes` (fill con ejes explícitos; `fillDiscoveryGrid` ahora delega).
- `src/lib/flights/providers/gflightsMatrix.ts` — `gflightsDurationSweep` (1 llamada `/price-graph` por valor de noches → barre el mes) + mock.
- `src/app/api/flights/discovery/route.ts` — modo mes (`windowDays`, `nightsMin/Max`, `startDate`, `returnDate` opcional) vía `monthDiscovery` (sweep nativo → fallback reservable capeado); back-compat del modo ±flex.
- `src/components/SearchForm.tsx` — submodo "El mes (ITA)" / "Afinar fechas" + inputs (ventana + noches min-max).
- `src/app/page.tsx` — envía params de mes cuando `calMode==="month"`.
- `src/lib/flights/discovery.test.ts` — tests de las 2 funciones nuevas.

Verificación: `npx tsc --noEmit` limpio · `npx vitest run` 143/143 · UI verificada en dev (toggle Mes↔Afinar y campos 30 / 7-10 / ±3 / ±2).

Pendiente Fase 1 (menor, opcional): rediseño de densidad de `DiscoveryGrid` para 30 filas (hoy funciona con scroll; ITA-like es polish).

---

## Registro de implementación — Fase 2 (hecha)

Archivos:
- `src/lib/flights/score.ts` (NUEVO) — `flightQualityOf` (escalas/duración/overnight/autoconexión), `isOvernight` (cruce de día), `scoreCell` (precio + penalizaciones), `ScoreWeights` + `DEFAULT_SCORE_WEIGHTS` (IA-ready: pesos configurables).
- `src/lib/flights/discovery.ts` — `DiscoveryPriceRow` + `DiscoveryCell` cargan calidad; `assembleDiscoveryGrid` propaga calidad y calcula `bestValue` (mejor score); `fillDiscoveryGridAxes` extrae calidad del itinerario elegido (`flightQualityOf`) por celda.
- `src/components/DiscoveryGrid.tsx` — badges por celda (directo/1e/2e · 🌙 nocturno · ⚠ autoconexión), doble resaltado (más barato + recuadro azul "mejor vuelo"), leyenda.
- `src/lib/flights/score.test.ts` (NUEVO, 11 tests) + `discovery.test.ts` (+2 tests bestValue).

Verificación: `tsc --noEmit` limpio · `vitest run` **156/156** · página carga sin errores de consola.

Nota: la calidad por celda aparece en el camino RESERVABLE (fan-out Ignav/LiteAPI). En el sweep nativo gflights (referencia, solo precio) las celdas quedan sin badges hasta que la **Fase 3** (verificación top‑K con Ignav) las enriquezca.

---

## Registro de implementación — Fase 3 (hecha)

Archivos:
- `src/lib/flights/discovery.ts`:
  - `DiscoveryCell` suma `state` ("priced"/"empty"/"uncomputed") y `currencyMismatch`.
  - `recomputeAggregates` + `dominantCurrency` — **normalización de moneda**: solo compara celdas en la moneda dominante de la grilla; las de otra moneda se marcan y NO entran al mínimo (resuelve CH‑3).
  - `topKDepartureNights(grid, k)` — las K celdas más baratas (candidatas a verificar).
  - `applyVerification(grid, verified)` — superpone precio VENDIBLE + calidad + fuente por celda (provenance), estado "empty" si se buscó y no hay vuelos; conserva la referencia y recalcula agregados (resuelve CH‑2).
  - `VerifiedCell` (tipo).
- `src/app/api/flights/discovery/route.ts`:
  - `verifyTopK` — verifica top‑K (K=8) con la 1ª fuente reservable (Ignav): solo K búsquedas, cacheadas.
  - `monthDiscovery` ahora hace las **dos capas**: mapa nativo (gflights, referencia) → verificación top‑K vendible → `source: "gflights+ignav"`.
- `src/components/DiscoveryGrid.tsx`: precio vendible (✓) con referencia en tooltip; 3 estados visibles (precio / `·` no calculada / `—` sin vuelos); celdas de otra moneda atenuadas; leyenda ampliada.
- Tests: `discovery.test.ts` +5 (estados, moneda, topK, applyVerification).

Verificación: `tsc --noEmit` limpio · `vitest run` **161/161** · página sin errores de consola.

Semántica elegida: `cheapest` (mapa del mes) se calcula por **precio de referencia** para mantener la forma coherente; las celdas verificadas anotan el **precio vendible** real (✓) y su calidad; `bestValue` usa la calidad recién verificada.

---

## Registro de implementación — Fase 4 (hecha)

La matriz ida×vuelta dejó de ser código huérfano: es una **forma seleccionable** del calendario.

Archivos:
- `src/components/SearchForm.tsx`: `calMode` suma `"matrix"`; el selector "Explorar" ahora tiene 3 opciones (El mes / Afinar / **Matriz ida×vuelta**); en modo matriz se muestra "± días (grilla)" (usa `depFlex`) y la fecha de vuelta vuelve a ser obligatoria (no es `monthMode`). Texto explicativo por modo.
- `src/app/page.tsx`: import `FlightMatrix` + tipo `FlightMatrixResult`; estado `matrix`/`setMatrix` (reset en cada búsqueda); branch `roundTrip && calMode==="matrix" && returnDate` → `POST /api/flights/matrix` (`outFlex=retFlex=depFlex`); `pickMatrixCell` (reusa `pickDiscoveryCell`); render `<FlightMatrix>`.
- Sin cambios en `/api/flights/matrix`, `matrix.ts`, `matrixFanout.ts`, `FlightMatrix.tsx` (ya existían y testeados).

Verificación: `tsc --noEmit` limpio · `vitest run` **161/161** · UI: la opción "Matriz ida×vuelta" aparece, muestra "± días (grilla)", re-exige fecha de vuelta y el botón queda deshabilitado sin ambas fechas.

---

## ✅ Plan COMPLETO — las 4 fases implementadas

Estado final: el calendario es **un motor con 4 formas seleccionables** (tira 1‑D · vecindad ±flex · mes×noches ITA · matriz ida×vuelta), multifuente por celda (referencia nativa + verificación top‑K vendible), con señal de vuelo + scoring, normalización de moneda y 3 estados de celda. Diseñado IA‑ready (formas + pesos como parámetros).

## Registro — Opcionales + fix de proveedores (hecho)

**Proveedores caídos → diagnóstico y arreglo:**
- Sidecars **gflights (8791)** e **itamx (8790)** estaban CAÍDOS → levantados (health OK).
- **itamx**: funcionaba, solo no estaba habilitado. Se agregó a `FLIGHTS_PROVIDERS` (.env.local) y a `.runtime-settings.json` (habilitación en vivo). `salesCity` ya se resuelve por `pos.ts` (market US→NYC, AR→BUE…); "Buenos Aires" (nombre) NO es válido, el código manda el código. **Sin apify** (queda afuera).
- **gflights**: sidecar arriba pero **walled** (anti-bot de Google devuelve vacío) — es externo, no hay bug de código. Para eso está el fallback.

**Opción #2 — sweep del mes multifuente** (`itamxCalendar.ts` + `discovery/route.ts`):
- Nuevo `itamxDurationSweep` (1 `/calendar` por valor de noches, stayDays=n). `monthDiscovery` ahora cascada **gflights → itamx** para el mapa de referencia; cuando gflights está walled, **itamx llena el mes con precios ITA reales**.

**Opción #3 — densidad de grillas** (`globals.css`): `.mx-scroll` con `max-height:70vh` + scroll en ambos ejes; fila de encabezado (`.mx-head`) y esquina (`.mx-corner`) fijas al hacer scroll (además de la 1ª columna, que ya lo era). Sirve a las 4 formas, sobre todo al mes (30 filas).

**Verificación e2e real** (POST /api/flights/discovery, mes, EZE→MIA, POS US):
- `source: "itamx+ignav"` (gflights walled → itamx → verificación Ignav). 12/12 celdas con precio.
- 8 celdas verificadas con **precio vendible** (ej. ref ITA $809.53 → **vendible Ignav $749.80**, 1 escala), señal de vuelo y `bestValue` con score.
- `tsc` limpio · **161 tests** · página 200.

*Nota: liteapi tiene matrix NATIVO de ventana ±flex (≤3 días), no cubre el mes → sigue alimentando las formas "matriz ida×vuelta" y "afinar", no el sweep del mes (que es de rango largo: gflights/itamx).*
