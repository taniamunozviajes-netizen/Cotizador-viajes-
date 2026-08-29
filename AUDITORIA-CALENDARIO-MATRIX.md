# Auditoría del Calendario / Matrix de vuelos

> Sesión de experto en el subsistema de descubrimiento de fechas del Cotizador.
> Fuente: consulta al grafo `graphify-out/` + lectura directa del código
> (`services/*-sidecar/main.py`, `src/lib/flights/*`, `src/app/api/flights/*`, `src/app/page.tsx`).
> Objetivo: entender qué hay hoy, compararlo con la idea "ITA Matrix" de las capturas,
> evaluar un modo multi-sistema, y dejar conclusiones para un plan posterior (todavía NO ejecutamos cambios).

---

> **⚠️ Corrección tras ver las capturas (v2).** Las capturas eran de ITA Matrix en modo
> **"See calendar of lowest fares"** con **Duration (nights): 7‑10** y **Sales City: Buenos Aires**.
> Eso NO es la matriz ida×vuelta clásica: es el modelo **salida × duración**, que es
> **precisamente el `/discovery` que ya tenés enchufado**. En la v1 de esta auditoría dije
> que las capturas eran el `/matrix` huérfano — **era incorrecto**. Corregido abajo. Buena
> noticia: **lo que ves hoy en ida-y-vuelta ya replica esas capturas.**

## 0. TL;DR (para leer en 30 segundos)

1. **Hoy existen TRES grillas distintas, no una.** El código tiene `/calendar` (tira 1‑D), `/matrix` (ida×vuelta 2‑D) y `/discovery` (salida×duración). **La UI actual solo usa dos: `/calendar` y `/discovery`.**
2. **Tus capturas = el `/discovery` que YA está en uso.** ITA Matrix "calendar of lowest fares" con rango de duración (7‑10 noches) es el modelo salida×duración. `DiscoveryGrid` lo reimplementa fielmente: calendario de fechas de salida + precio por noche. Lo que "no entendías" es que el nombre interno es *discovery/duración*, pero la pantalla es la de tus capturas.
3. **Lo que SÍ está huérfano es otra cosa:** el `/matrix` **ida×vuelta** (`FlightMatrix.tsx` + `/api/flights/matrix`) — una vista **distinta** a las capturas (grilla fecha-ida × fecha-vuelta). Nadie lo llama en `page.tsx`. Es una vista extra ya construida, no "lo de las capturas".
4. **El motor real ya ES multi-sistema**, pero en modo **cascada** (el primero que trae precios gana), no en modo **merge** (comparar todas las fuentes y quedarse con la mejor por celda). La única parte que sí hace merge por celda es `/discovery` con los buscadores reservables.
5. **El objetivo "menor precio + mejores vuelos" se cumple a medias.** Las grillas optimizan **solo por precio**. ITA en tus capturas ya marca "overnight flights" (ícono luna) por celda — señal de calidad que **nuestra grilla no guarda**. "Mejores vuelos" (escalas, duración, autoconexión, nocturno, equipaje) **no está modelado**. Ahí está el mayor riesgo.

---

## 1. Cómo funciona HOY (mapa real del sistema)

### 1.1 Las tres grillas

| Ruta | Modelo | Ejes | Componente UI | ¿La usa el front? |
|------|--------|------|---------------|-------------------|
| `POST /api/flights/calendar` | Calendario 1‑D | tira de fechas de ida (solo ida) | `FlightCalendar` | ✅ Sí (modo calendario, **one-way**) |
| `POST /api/flights/discovery` | Descubrimiento por **duración** = **tus capturas (ITA "calendar of lowest fares" + Duration 7‑10)** | filas = fecha de salida · columnas = **noches** | `DiscoveryGrid` | ✅ Sí (modo calendario, **ida y vuelta**) |
| `POST /api/flights/matrix` | Matriz **ida × vuelta** (date grid clásico, vista distinta a las capturas) | filas = fecha ida · columnas = fecha vuelta | `FlightMatrix` | ❌ **No — código huérfano** |

**Decisión de ruteo en `src/app/page.tsx:228-254`:**

```
modo "calendar" + roundTrip + returnDate  → /api/flights/discovery  (salida × noches)
modo "calendar" + solo ida                → /api/flights/calendar   (tira 1-D)
modo búsqueda normal                      → /api/flights (+ referencia)
```

→ **`/matrix` nunca se dispara.** El modo ida-y-vuelta te muestra la grilla salida×duración (`/discovery`), que **es lo que replican tus capturas de ITA**. El `/matrix` ida×vuelta es una vista **extra** ya construida pero desconectada.

**Correspondencia captura ↔ código (verificado):**

| En la captura de ITA | En nuestro código |
|---|---|
| "See calendar of lowest fares" + Start Date | modo `calendar` roundTrip → `/discovery` |
| **Duration (nights): 7‑10** | `nightsOptions` = `baseNights ± nightsFlex` (`buildNightsRange`) |
| Calendario de fechas de salida (oct.) | `departureDates` = `buildDepartureWindow` (filas) |
| Popup "Trip Duration Options: 7n/8n/9n/10n" | columnas de noches; celda = round-trip más barato por (salida, noches) |
| Precio naranja resaltado (más barato) | `grid.cheapest` |
| **Sales City: Buenos Aires / Currency USD** | `salesCity` + `currency` (sidecar itamx, POS) |
| Ícono luna "overnight flights" por celda | ⚠️ **no lo guardamos** (ver CH‑1) |
| Filtros Airlines / Stops | `maxStops` sí; filtro por aerolínea **no** en la grilla |

### 1.2 Las fuentes de datos (providers) y qué sabe hacer cada una

Contrato explícito de capacidades en `src/lib/flights/types.ts` (`FlightCapabilities`). Estado real:

| Provider | `priceCalendar` | `nativeMatrix` | `reservableSearch` | Reservable / vendible | Rol |
|----------|:---:|:---:|:---:|:---:|-----|
| **ignav** | ✅ | ❌ | ✅ | ✅ **Sí (emite + markup)** | Verdad vendible; fan-out pago |
| **liteapi** | ✅ | ✅ | ✅ | ✅ Sí | Matrix nativo reservable (requiere "enablement") |
| **gflights** (`fli`) | ✅ | ✅ | ❌ | ❌ Referencia | Google Flights: 1 llamada, barato |
| **itamx** (ITA Matrix) | ✅ | ❌ | ❌ | ❌ Referencia | Precio ITA; loop 1 búsqueda/día (lento) |
| **apify-gflights** | ❌ | ❌ | ❌ | ❌ Referencia | Comparación de mercado |

**Clave de negocio:** las fuentes de referencia (gflights, itamx, apify) muestran precios **NO reservables y SIN markup**. Solo Ignav (y LiteAPI) producen el **precio de venta real**.

### 1.3 Las cascadas (orden de preferencia por costo/latencia)

**Calendario 1‑D** (`calendar/route.ts`):
```
1) gflights  → price-graph: 1 sola llamada para todo el mes (gratis, segundos)   ← ideal
2) liteapi   → loop reservable por día (vendible)
3) itamx     → loop 1 búsqueda ITA por día (LENTO, N llamadas)
4) ignav     → loop reservable por día (fallback preciso, pago)
```

**Matriz ida×vuelta** (`matrix/route.ts`, hoy huérfana):
```
1) liteapi matrix nativo (reservable)
2) gflights matrix (referencia; 1 llamada por largo de estadía distinto)
3) fan-out Ignav (loop pago, capeado a 30 pares centrados)
```

**Discovery salida×duración** (`discovery/route.ts`, EN USO):
```
1) Matriz nativa (liteapi→gflights) REPROYECTADA a duración: (ida,vuelta) → (salida, noches=vuelta−ida)
2) Fan-out MERGE de buscadores reservables (Ignav + LiteAPI): busca cada celda en TODOS y toma el más barato (capeado a 40 combos centrados)
```

### 1.4 El truco inteligente del sidecar (por qué la matriz es barata)

En `services/gflights-sidecar/main.py:402` (`matrix()`), en vez de una llamada por celda (N²), agrupa por **largo de estadía**:

> Una matriz ida×vuelta = **una** llamada `SearchDates(duration=noches)` por cada valor de estadía distinto. `fli` devuelve, para todo el rango de fechas de ida, el par (ida, vuelta) más barato con esa estadía exacta. Cada llamada llena una "diagonal". Total = cantidad de estadías distintas (grilla 7×7 ≈ ≤13 llamadas, no 49).

Esto es genuinamente bueno y es la razón por la que la matriz nativa es viable. **Vale la pena conservar esta idea.**

---

## 2. La idea de las capturas vs lo que tenemos (CORREGIDO)

Tus capturas muestran ITA Matrix en modo **"calendar of lowest fares" con rango de duración**:
Start Date + **Duration 7‑10 noches**, calendario de **fechas de salida**, y al elegir un día un
popup con el precio **por cada duración**. Eje columnas = **noches**, no fecha de vuelta absoluta.

- **Eso ES exactamente `/api/flights/discovery` + `DiscoveryGrid`** — el que **ya está enchufado** en tu front para ida y vuelta. Las capturas no son una funcionalidad que falte: son la que **ya tenés funcionando**. La confusión era de nombre (interno le decimos "discovery/duración"; ITA le dice "calendar of lowest fares").
- **El `/matrix` ida×vuelta clásico** (filas = ida, columnas = fecha de vuelta absoluta) es una vista **distinta** a las capturas. Está escrita y testeada (`matrix.test.ts`, `matrixFanout.test.ts`) pero **desenchufada**. Sería una **vista adicional**, no lo que pediste.

**Las tres son preguntas distintas:**

| | Discovery salida×duración (**= tus capturas, EN USO**) | Matriz ida×vuelta (huérfana) | Calendario 1‑D (en uso, one-way) |
|---|---|---|---|
| Pregunta | "Salgo cerca de X y me quedo N‑M noches, ¿qué conviene?" | "¿Qué combinación exacta ida/vuelta es más barata?" | "¿Qué día de ida es más barato?" |
| Eje columnas | **noches (duración)** | fecha de vuelta absoluta | (ninguno: tira) |
| Espejo de | ITA "calendar of lowest fares" + Duration | ITA date grid clásico | Google Flights price graph |
| Estado | ✅ en uso | ✅ construido, huérfano | ✅ en uso |

**Conclusión de esta sección:** el sistema que hoy corre en ida-y-vuelta **ya es** el de tus capturas.
No hay que "traer" nada: hay que **mejorar** ese `/discovery` (señal de vuelo por celda, overnight,
merge multi-fuente). El `/matrix` ida×vuelta queda como decisión aparte: sumarlo como vista opcional o borrarlo.

---

## 3. Casos hipotéticos donde NO se cumple "menor precio + mejores vuelos"

Estos son los agujeros reales del diseño actual. Los ordeno por gravedad.

### 🔴 CH‑1 — "Mejores vuelos" no existe en la grilla
Las celdas de `matrix`/`discovery` llevan **solo `price` + `currency`**. No llevan escalas, duración, autoconexión ni equipaje.
**Escenario:** celda A = US$ 612, 1 escala, 11 h, con equipaje. Celda B = US$ 598, 2 escalas + **autoconexión** (self-transfer), 27 h, sin valija. La grilla resalta **B como "la más barata"** y el vendedor la ofrece. El cliente termina con un itinerario peor por US$ 14. **El objetivo "mejores vuelos" se rompe silenciosamente.**
`FlightCalendar` sí guarda un `result` por día; `matrix`/`discovery` **no** guardan el itinerario, solo el número.

### 🔴 CH‑2 — Precio de referencia ≠ precio vendible
La cascada suele resolver con **gflights/itamx (referencia, sin markup, no reservable)**. La celda dice US$ 480; al hacer clic y cotizar en Ignav, el precio real vendible es US$ 560 (o no hay disponibilidad).
**Resultado:** la "más barata" de la grilla no es la más barata que **podés vender**, ni siquiera existe a ese precio. El menor-precio mostrado es un espejismo de marketing, no una oferta.

### 🟠 CH‑3 — Mezcla de monedas al comparar
`assembleMatrix` (`matrix.ts:104`) y `assembleDiscoveryGrid` (`discovery.ts:125`) eligen la celda mínima comparando **el número `price` directo, sin normalizar moneda**. Si una fuente devuelve algún valor en ARS y el resto en USD (el sidecar `fli` infiere región por IP si no llega bien `country`/`currency` — ver aviso en `gflights-sidecar/main.py:220`), `min(480 USD, 90000 ARS)` da un ganador absurdo.
**Escenario:** POS mal configurado → una fila en ARS → la matriz resalta una celda que en realidad es carísima.

### 🟠 CH‑4 — Pasajeros ignorados en el precio por fecha
El sidecar de matriz (`matrix()`) y el price-graph arman `PassengerInfo(adults=...)` **sin children/infants**. La grilla de una familia (2+2) muestra precios de **1 adulto** por fecha.
**Escenario:** la fecha "más barata para 1 adulto" no es la más barata para 2 adultos + 2 niños (las clases tarifarias por edad cambian el ranking). Se elige mal la fecha.

### 🟡 CH‑5 — El cap centrado esconde el verdadero mínimo
`fanoutMatrix` capea a 30 pares y `fillDiscoveryGrid` a 40, **priorizando cercanía a la fecha base**. Con flex ancho (±5/±5 = 121 pares) se buscan solo los 30-40 del centro.
**Escenario:** el mínimo real está en la esquina (salís 5 días antes y te quedás 4 noches menos = tarifa promo). Esa celda queda **fuera del cap** → aparece vacía → el usuario cree que "no hay precio" ahí, cuando en realidad nunca se calculó. Vacío por costo ≠ vacío por falta de vuelos, y la UI no los distingue.

### 🟡 CH‑6 — Huecos por reproyección en discovery
La matriz nativa se reproyecta a duración (`matrixToDurationRows`). La ventana nativa centra las vueltas en `returnDate ± flex`, entonces las noches cubiertas son `baseNights ± 2·flex` en los bordes pero **incompletas**: combinaciones (salida temprana × muchas noches) pueden **no tener celda** en la matriz nativa y aparecer vacías, aunque existan vuelos.
**Escenario:** columna "9 noches" llena en el centro pero con huecos en las filas extremas → el cliente no ve una opción válida y más barata.

### 🟡 CH‑7 — Cascada + caché ⇒ base inconsistente
La fuente ganadora varía por búsqueda y queda cacheada (TTL×3 para referencia). Dos búsquedas casi iguales pueden mostrar una desde `gflights` y otra desde `ignav`, con **precios no comparables** entre sí (con/sin markup, referencia/vendible). El vendedor compara peras con manzanas sin saberlo.

### ⚪ CH‑8 — Empate de precio sin criterio de desempate
Cuando dos celdas empatan en precio, gana la primera por orden de iteración (fecha), no por calidad de vuelo. Sin señal de vuelo (CH‑1) no hay forma de desempatar "bien".

---

## 4. Comparación de arquitecturas (lo cableado vs multi-sistema vs lo que tenemos)

### Opción A — "Lo que cableamos" (una sola fuente fija, ej. solo gflights o solo Ignav)
- ✅ Simple, predecible, barato (gflights = 1 llamada).
- ❌ gflights se "walletea" (anti-bot) → grilla vacía sin red. Ignav solo → caro y lento en grillas grandes.
- ❌ Referencia pura no es vendible; Ignav puro no da "forma del mes" barata.

### Opción B — Lo que tenemos hoy (cascada por capacidad)
- ✅ Nunca vuelve vacío en silencio (siempre hay fallback).
- ✅ Prioriza lo barato/rápido y cae a lo preciso.
- ✅ Contrato de capacidades limpio (`FlightCapabilities`) — agregar fuente no toca los `if`.
- ❌ Base inconsistente entre búsquedas (CH‑7).
- ❌ Solo el **primero** que responde; no aprovecha que otra fuente tenga mejor precio real en esa celda.
- ❌ Sigue siendo **price-only** (CH‑1) y **referencia≠vendible** (CH‑2).

### Opción C — Multi-sistema MERGE por celda (lo que pedís)
Para **cada celda**, consultar varias fuentes y quedarse con la mejor, guardando **de qué fuente salió** (provenance).
- ✅ Mejor precio real por celda (no el de la primera fuente que contestó).
- ✅ Discovery **ya hace esto** con buscadores reservables (`fillDiscoveryGrid` toma el `min` por celda entre Ignav+LiteAPI). La pieza existe; falta extenderla a matrix/calendar y a las fuentes de referencia con etiqueta.
- ✅ Permite mostrar "US$ 480 (referencia) · US$ 560 vendible" en la misma celda → transparencia y desempate.
- ❌ Más llamadas (costo/latencia) → hay que capear y cachear con cuidado.
- ❌ Requiere normalizar moneda antes de comparar (arregla CH‑3).

**Veredicto:** **Opción C es la dirección correcta, y el 60% ya está construido.** No hay que reescribir: hay que (a) reconectar la matriz, (b) generalizar el merge por celda con provenance, (c) meter señal de vuelo mínima en cada celda.

---

## 5. Alternativas de cálculo (más allá de "el mínimo gana")

El corazón del problema es que hoy `cheapest = min(price)`. Alternativas:

### Alt‑1 — Score compuesto en vez de precio puro (resuelve CH‑1/CH‑8)
Puntuar cada celda con precio **y** calidad de vuelo:
```
score = precioVendible
      + w_escala   · escalas
      + w_duracion · max(0, duracionMin − duracionMinDelMejor)
      + w_self     · (autoconexión ? 1 : 0)
      + w_nocturno · (llega/sale de madrugada ? 1 : 0)
```
La grilla resalta el **mejor score**, no el número más chico. Los pesos (`w_*`) configurables por agencia. Requiere que cada celda cargue al menos `{stops, durationMinutes, selfTransfer}`.

### Alt‑2 — Dos capas: descubrir barato, verificar preciso (resuelve CH‑2 con costo controlado)
1. **Capa referencia (barata):** gflights price-graph/matrix → 1‑2 llamadas → arma la "forma" completa del mes.
2. **Capa vendible (cara, top‑K):** tomar solo las **K celdas más prometedoras** (p. ej. las 5 más baratas de la referencia) y verificarlas con Ignav para precio real + calidad de vuelo.
→ Grilla completa y barata, con las candidatas reales confirmadas. Es el mejor balance costo/exactitud.

### Alt‑3 — Normalización de moneda obligatoria (resuelve CH‑3)
Antes de comparar, convertir todo a la moneda de cotización (o **descartar** celdas cuya moneda ≠ esperada). Nunca `min()` sobre monedas mixtas.

### Alt‑4 — Distinguir "vacío por costo" de "vacío por sin-vuelos" (resuelve CH‑5/CH‑6)
Tres estados de celda: `con-precio` · `no-calculada` (fuera del cap / hueco de reproyección) · `sin-resultados`. La UI las pinta distinto y ofrece "calcular esta celda" on-demand. El usuario deja de leer huecos como "no hay vuelos".

### Alt‑5 — Presupuesto de llamadas adaptativo
En vez de cap fijo (30/40), presupuesto por costo: gastar las llamadas donde más varía el precio (más densas cerca de fines de semana/feriados, más ralas donde la referencia ya es plana). Explora el mismo presupuesto con mejor cobertura del mínimo real.

---

## 6. Un modo "multi-sistema" concreto (para el plan futuro)

Idea de producto: un **toggle "Multi-sistema"** que, en las grillas, en vez de cascada haga merge y muestre provenance por celda.

- **Celda multi-fuente:** precio vendible (Ignav/LiteAPI) como principal + precio referencia (gflights/itamx) como secundario, con un iconito de fuente.
- **Badge de calidad:** ✈ directo / ↺ 1 escala / ⚠ autoconexión, por celda (de Alt‑1).
- **Resaltado doble:** "mínimo precio" y "mejor score" pueden ser celdas distintas → resaltar ambas.
- **Reutiliza lo existente:** `fillDiscoveryGrid` ya mergea; `FlightCapabilities` ya declara quién puede qué; `source` ya viaja en la respuesta. Falta llevar `source` a **nivel celda** (hoy es a nivel grilla) y sumar los campos de vuelo.

Costo: el merge multiplica llamadas por Nº de fuentes reservables. Se controla con Alt‑2 (verificar solo top‑K) + caché por celda (ya existe `flightCacheKey`).

---

## 7. Qué modificaría (borrador, todavía SIN ejecutar)

Prioridad por impacto/esfuerzo:

| # | Cambio | Resuelve | Esfuerzo |
|---|--------|----------|:---:|
| 1 | **Enriquecer `/discovery` (tus capturas)** — es la prioridad real, es la pantalla en uso. Ver cambios 2‑6. | — | — |
| 1b | **Decidir el destino de la matriz ida×vuelta huérfana**: sumar `FlightMatrix` como vista opcional **o** borrar ruta/componente/tests. No es lo de las capturas, pero hoy es deuda muerta. | Deuda técnica | Bajo |
| 2 | **Cargar señal de vuelo en cada celda** (`stops`, `durationMinutes`, `selfTransfer`, **overnight** — ITA ya lo muestra con la luna) en discovery/matrix, como ya hace `FlightCalendar` con `result`. | CH‑1, CH‑8 | Medio |
| 3 | **Normalizar/validar moneda** antes de todo `min()` de celda. | CH‑3 | Bajo |
| 4 | **Distinguir 3 estados de celda** (con-precio / no-calculada / sin-resultados) en tipos + UI. | CH‑5, CH‑6 | Medio |
| 5 | **Merge por celda con provenance** (generalizar `fillDiscoveryGrid` a las 3 grillas; `source` a nivel celda). | CH‑7, multi-sistema | Medio |
| 6 | **Score compuesto configurable** (Alt‑1) con resaltado "mejor precio" + "mejor vuelo". | CH‑1 | Medio |
| 7 | **Capa top‑K vendible** (Alt‑2): verificar con Ignav solo las K más baratas de la referencia. | CH‑2 | Alto |
| 8 | **Propagar pasajeros completos** (children/infants) al sidecar de matriz/price-graph. | CH‑4 | Bajo |

---

## 8. Conclusiones (mías, de experto)

1. **Tus capturas ya están funcionando en el producto:** ITA "calendar of lowest fares" + Duration 7‑10 = el modelo salida×duración = `/api/flights/discovery` = `DiscoveryGrid`, que es lo que corre hoy en ida-y-vuelta. No falta traer nada; el trabajo es **mejorar esa grilla**. (Aparte, existe una segunda vista —matriz ida×vuelta clásica— construida pero desconectada: decidí si la sumás como opción o la borrás; es independiente de las capturas.)

2. **Lo que tenemos (cascada) es una base sólida, no algo para tirar.** El contrato de capacidades y los fallbacks garantizados están bien pensados. El salto de calidad **no** es cambiar de arquitectura: es **enriquecer la celda** (precio vendible + calidad de vuelo + fuente) y **mergear en vez de cascada**. Eso convierte lo actual en el multi-sistema que pedís sin reescribir.

3. **El objetivo real "menor precio + mejores vuelos" hoy solo cumple medio objetivo** (menor precio, y encima de referencia). "Mejores vuelos" está ausente de la grilla. Ese es el hueco #1 a cerrar (cambios 2 y 6). Sin señal de vuelo, cualquier "más barato" que resaltemos puede ser un mal viaje.

4. **El mejor cálculo no es "min precio" sino un score de dos capas:** referencia barata para la forma del mes + verificación vendible top‑K + score que penaliza escalas/duración/autoconexión. Es exactamente lo que un vendedor experto hace a mano; solo hay que codificarlo.

5. **Multi-sistema: sí, y barato de lograr** — `fillDiscoveryGrid` ya prueba que el merge por celda funciona. Extenderlo + provenance + normalización de moneda te da el modo multi-sistema con transparencia, controlando costo con caché y top‑K.

---

---

## 9. El hallazgo grande: modelo "ventana ±flex" vs modelo "mes completo" de ITA (v3)

> Disparado por la captura de la UI actual: **Origen/Destino + Fecha ida + Fecha vuelta + `± días salida: 3` + `± noches: 2`**.
> Tenías razón: **no exploramos como ITA.** Y esto es más importante que todo lo anterior.

### 9.1 Los dos modelos no son el mismo con otros números — son distintos

| | **Nuestro `/discovery` actual** | **ITA (tus capturas)** |
|---|---|---|
| Qué pedís | fecha de ida **+ fecha de vuelta** concretas + flex | Start Date + **rango de noches** (7‑10). Sin vuelta. |
| Eje salidas | `fecha_ida ± depFlex` → **máx ±5 = 11 días** (default ±3 = **7 días**) | **todo el mes (~30 días)** |
| Eje noches | `baseNights ± nightsFlex`, **centrado y derivado** de (vuelta−ida) | **rango explícito min‑max** (7,8,9,10) |
| Cobertura típica | ~7 días × ~5 noches, **capeada a 40 celdas** | ~30 días × 4 noches = **120 celdas** |
| Naturaleza | **afinar alrededor de un par de fechas que ya tenés en mente** | **descubrir a ciegas la mejor fecha del mes** |

**Traducción:** lo tuyo es un **"zoom" de vecindad**; ITA es un **"mapa" del mes**. Son herramientas para dos momentos distintos del vendedor.

### 9.2 Por qué esto rompe "menor precio" de forma estructural (no es un bug, es el modelo)

En tu propia captura de ITA, las celdas más baratas (**622 US$**) están dispersas en **oct 12, 13 y 26**.
Si en nuestra UI el vendedor centra en **18/10 con ±3**, la ventana es **15–21 oct**. Resultado:

- **Ninguno** de los 622 (12, 13, 26) entra en la ventana.
- La grilla resalta como "más barata" una celda de ~709 que es el mínimo **local**, no el del mes.
- El vendedor cree que vio "lo más barato" y perdió **~90 US$ por pasajero** que ITA sí muestra.

Esto no es el CH‑5 (cap) ni el CH‑6 (huecos): es más grave. **Aun con el cap infinito y sin huecos, la ventana de ±3/±5 días no alcanza a ver el mes.** El mínimo del mes queda fuera del dominio de búsqueda por diseño.

### 9.3 ¿Conviene el modelo ITA? Sí, y además es barato de hacer

Lo mejor: **el motor barato para "mes completo" YA existe** en el proyecto.

- `gflights price-graph` = **1 sola llamada** para todo un rango de fechas (lo usa el calendario 1‑D hoy).
- `gflights matrix` (sidecar) agrupa por **largo de estadía**: para noches 7‑10 son **4 llamadas** que cubren el **mes entero** (no 120). Es exactamente el truco de ITA/`SearchDates(duration)`.

O sea: la razón por la que hoy la grilla es una ventanita **no es técnica** — es que el modelo de datos exige un par ida/vuelta y usa `±flex`. El camino nativo (gflights/ITA) escala al mes **gratis**; solo el fan‑out de Ignav es caro por celda, y ése se reserva para verificar el top‑K (Alt‑2), no para barrer el mes.

### 9.4 Hipótesis de cuándo el modelo ±flex SÍ sirve (no tirarlo)

- El cliente ya casi tiene fechas ("salgo el 18, vuelvo el 25, pero muevo un par de días"). Ahí el zoom ±3/±2 es más rápido y directo que un mapa de 30 días.
- Por eso la recomendación no es reemplazar, es **cambiar cuál es el modo primario**.

### 9.5 Recomendación concreta (modelo objetivo)

**Hacer el `/discovery` primario igual a ITA, y dejar el ±flex como modo secundario "afinar".**

Inputs nuevos (modo primario "Explorar el mes"):
```
Desde (fecha inicio)      → ej. 01/10   (o "mes de octubre")
Ventana de salida (días)  → ej. 30      (no ±3; una ventana hacia adelante)
Noches: min – max         → ej. 7 – 10  (rango explícito, como ITA; NO ±flex derivado)
[Fecha de vuelta pasa a OPCIONAL: si la ponés, solo prellena el rango de noches]
```

Motor:
```
1) NATIVO primero (gflights/SearchDates por duración): 1 llamada por cada valor de noches
   (7,8,9,10 → 4 llamadas) que cubre TODA la ventana de salida del mes. Barato, referencia.
2) TOP‑K vendible (Ignav): verificar solo las K celdas más baratas del mes para precio real
   + calidad de vuelo. (Alt‑2). No se barre el mes con fan-out.
```

### 9.6 Qué habría que tocar (esbozo, sin ejecutar)

| Pieza | Hoy | Cambio |
|---|---|---|
| `buildDepartureWindow` (`discovery.ts`) | `base ± flex` (máx 11 días) | ventana hacia adelante `[start .. start+N]`, N hasta ~30–60 |
| `buildNightsRange` (`discovery.ts`) | `baseNights ± flex` simétrico | `min..max` **explícito** (como "7‑10") |
| Schema ruta (`discovery/route.ts`) | `depFlex≤5`, `nightsFlex≤4`, returnDate obligatorio | `windowDays≤~60`, `nightsMin/nightsMax`, returnDate **opcional** |
| Cascada | nativo→fan-out completo capeado a 40 | **nativo cubre el mes** → fan-out **solo top‑K** |
| UI (`SearchForm.tsx`) | `± días salida` / `± noches` | "Ventana de salida (días)" + "Noches min–max"; vuelta opcional; texto que explique "explora el mes" |
| Componente `DiscoveryGrid` | grilla ±flex | grilla del mes (scroll horizontal por semanas, como ITA) |

### 9.7 Contras a tener en cuenta

- **Referencia vs vendible** sigue: el mapa del mes es referencia (gflights). El precio vendible solo aparece tras verificar top‑K con Ignav (por eso Alt‑2 es parte del paquete, no opcional).
- **Densidad visual**: 30×4 = 120 celdas piden un diseño con scroll/semanas (ITA lo resuelve con el calendario mensual + popup de duración). Tu grilla actual de vecindad no escala visualmente sin rediseño.
- **Nativo puede caerse** (anti-bot gflights): el fallback sigue siendo Ignav, pero barrer un mes con Ignav es caro → en ese caso, degradar a "ventana ±flex" automáticamente (el modo secundario funciona como red de seguridad).

---

*Próximo paso sugerido (cuando quieras): convertir esto en un plan. El orden natural quedó claro con tu última observación:*
1. *__Ampliar el modelo de `/discovery` a "mes × rango de noches" nativo-first (sección 9)__ — es lo que hace que "menor precio" deje de ser un mínimo local. Es el cambio de mayor impacto.*
2. *__Señal de vuelo + overnight por celda (cambios 2‑6)__ — para que "mejores vuelos" exista.*
3. *__Multi-sistema merge + top‑K vendible (Alt‑2, sección 6)__ — precisión y transparencia.*
4. *__Decidir la matriz ida×vuelta huérfana (1b)__ — aparte, bajo esfuerzo.*

*El modo ±flex actual no se tira: pasa a ser el "afinar alrededor de fechas casi fijas" y la red de seguridad si el nativo se cae.*

---

## 10. Conclusión final: un motor único, formas seleccionables, IA que elige (v4)

**Decisión de arquitectura recomendada:** unificar todo el calendario en **UN motor multi-sistema**,
con **varias formas** intercambiables encima, y la **IA como selector**. No es una mega-grilla que
corre todo a la vez (sería caro e ilegible): es un motor con presets.

Las 4 vistas de hoy son la **misma primitiva** (un set de celdas `(salida, vuelta/noches)` resueltas a
precio+calidad); solo cambia cómo se genera el set y cómo se dibuja.

### 10.1 Las 5 capas

| Capa | Rol | Estado actual |
|---|---|---|
| **1. Intención** | restricciones del cliente (origen/destino, pax, cabina; salida=fecha/ventana/mes; vuelta=fecha/rango-noches/abierta) | parcial (form fijo) |
| **2. Generador de forma** | de la intención → set de celdas + vista: tira 1‑D · vecindad ±flex · **mes×noches (ITA)** · matriz ida×vuelta | existen como rutas separadas |
| **3. Resolvedor multi-fuente (por celda)** | nativo-first (gflights/itamx, barato) → merge referencia (normaliza moneda, guarda fuente) → top‑K vendible (Ignav/LiteAPI) | discovery ya mergea reservables; falta generalizar |
| **4. Scoring & presentación** | rankea por score (precio + calidad); resalta "mejor precio" y "mejor vuelo"; muestra fuente | no existe (hoy solo min-precio) |
| **5. IA (objetivo final)** | del brief NL infiere intención → **elige la forma** → setea pesos → decide dónde gastar top‑K → recomienda 2‑3 combos explicados | futuro |

### 10.2 Por qué unificar es lo que habilita la IA

Si las formas son **4 code-paths distintos**, la IA tendría que orquestar cada uno. Si son **presets de
un motor único**, la IA solo elige **parámetros** (forma + pesos + presupuesto). Ahí *"la IA elige la mejor
búsqueda de calendario"* deja de ser un deseo y es simplemente **seleccionar un preset y unos números**.
**La unificación no es un lujo: es el prerrequisito de la IA.**

### 10.3 Reglas para no romper el costo

- **Multi-sistema = multi-FUENTE por celda + multi-FORMA disponible.** NO correr las 4 formas juntas: una por búsqueda.
- **Vendible solo en top‑K**; el resto es referencia (marcado en la UI).
- **±flex no se tira**: preset "afinar" + red de seguridad si el nativo se cae.
- Caché por celda (`flightCacheKey` ya existe) + presupuesto de llamadas.

### 10.4 Cuánto ya está construido (no es reescribir)

- ✅ Resolvedor que mergea por celda (`fillDiscoveryGrid`).
- ✅ Contrato de capacidades por fuente (`FlightCapabilities`).
- ✅ Motor nativo barato que barre rangos (sidecars gflights `price-graph`/`matrix`, itamx `calendar`).
- ✅ `source` viajando en la respuesta (falta bajarlo a nivel celda).
- ⬜ Falta: forma mes×noches, señal de vuelo por celda, scoring, normalización de moneda, top‑K vendible, y la capa IA.

**Veredicto final:** SÍ al multi-sistema grande, entendido como **motor único + formas + IA**. Es la
base correcta y además la que vuelve el objetivo de IA alcanzable. Con esto cerramos la fase de
auditoría; el siguiente paso es convertir las secciones 7, 9 y 10 en un **plan priorizado**.
