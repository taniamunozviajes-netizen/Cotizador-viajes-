# Pendientes, Configuración e Investigación del Calendario ITA

> Documento de estado — 2026-08-30. Resume lo **hablado y NO codeado** (pendientes +
> ideas de configuración) y documenta el **problema del calendario de ITA Matrix**
> (qué pasa, qué probamos, soluciones posibles). Complementa
> `PLAN-PISO-PRE-IA-v2.md`, `PLAN-ITA-CALENDAR-NATIVO.md` y la sección 0 de
> `AUDITORIA-TECNICA-PRE-IA.md`.

---

## 1. Pendientes hablados (NO codeados)

Cosas decididas/charladas que quedaron para un plan aparte, sin implementar:

1. **Orquestador único de búsqueda-por-fecha** (P4/P5 de la auditoría). Hoy las rutas
   `/calendar`, `/matrix` y `/discovery` reimplementan su propia cascada con
   `catch {}` silencioso, sin el timeout + circuit-breaker + métricas que sí tiene el
   agregador de la búsqueda principal (`aggregate.ts`). Falta extraer una capa única
   que reciba la "forma" (1-D / matrix / mes×noches / ±flex) + las fuentes por
   `capability` y aplique resiliencia a TODAS las rutas. Es el ítem más largo del plan
   pre-IA; se dejó para una pasada dedicada con el sistema ya estable.

2. **Modelo de datos IA-ready completo.** Extender `FlightResult` con procedencia rica
   (`fetchedAt`, `estimated|confirmed`, `sellable|reference` por ítem), condiciones de
   tarifa (cambio/cancelación), equipaje con semántica única, y normalización FX a la
   moneda de cotización + envelope de respuesta uniforme entre rutas. Hoy el
   `FlightResult` ya codifica procedencia BÁSICA (`provider` = fuente, `bookable` =
   vendible vs referencia); falta el resto.

3. **Deploy — decisión abierta de la usuaria.** VM/máquina propia (los sidecars Python
   en `localhost` siguen válidos) vs serverless/Vercel (habría que externalizar
   sidecars a un servicio de larga vida y mover cache/métricas a Redis). Asunción por
   defecto mientras no se decida: **VM**. No bloquea nada de lo anterior.

4. **Calendario comparativo multi-proveedor** (feature nueva, ver §2). Hoy el
   calendario es cascada "gana-el-primero" (una sola fuente etiquetada con `source`).
   La usuaria prefiere poder **comparar varias fuentes lado a lado** y que el modo sea
   **configurable**. Se planifica aparte.

5. **Fuente del calendario ITA — sin decidir** (ver §3). El "calendario nativo en 1
   llamada" (Tanda 1) resultó **impreciso/incompleto** vs la web de ITA. La decisión de
   cómo seguir (revertir al loop, dejarlo como preview, reversear el background
   program, u otra fuente) quedó **pendiente**.

---

## 2. Qué pondríamos en la Configuración (`/configuracion`)

El panel `/configuracion` ya existe (overrides de runtime vía `.runtime-settings.json`,
sin reiniciar). Lo que YA tiene + lo que sumaríamos:

### Ya existe (overrides en vivo)
- **Markup** por defecto (vuelos y hoteles).
- **Proveedores habilitados** (`FLIGHTS_PROVIDERS`), en orden.
- **Sales City / POS** de ITA (`itamxSalesCity`).
- **Cache TTL** (minutos).
- Mercado / moneda por defecto.

### A sumar (charlado, no codeado)
- **Modo de calendario:** `una-fuente` (cascada, gana-el-primero — actual) vs
  `comparar-varias` (varias fuentes lado a lado). ← núcleo del pedido nuevo.
- **Qué fuentes entran a la comparación** del calendario (ITA / Travelpayouts / Ignav /
  LiteAPI / gflights), con orden/prioridad. Considerar: normalizar **moneda** a la de
  cotización antes de comparar y marcar las no-comparables; y el **costo** (Ignav es
  pago por día; ITA/Travelpayouts son 1 llamada).
- **Método del calendario ITA** (según se resuelva §3): `summarizer nativo (rápido,
  aprox.)` vs `search por fecha (preciso, lento)`.
- **Fuente de referencia de Google Flights:** `híbrido gflights→SearchApi` (elegido) /
  `SearchApi-only` / `off`. (Hoy hardcodeado al híbrido en la orquestación.)
- **Toggle Apify** (`GFLIGHTS_APIFY_FALLBACK`, hoy env; default false) — exponerlo o
  dejarlo deprecado.
- **checkAvailability / maxStops** del calendario/búsqueda como parámetros visibles
  (afectan cobertura vs velocidad).

---

## 3. ITA Matrix — el problema del calendario

### 3.1 Qué pasa
El **calendario nativo de ITA** que implementamos en Tanda 1 (`POST /calendar-native`,
summarizer `calendar` en 1 llamada) es una **aproximación con pérdida**: devuelve
precios **más altos** y con **huecos de fechas** comparado con la web de ITA
(`matrix.itasoftware.com`). No es equivalente. Para cotizar no es confiable como fuente
de precio.

### 3.2 Evidencia (EZE→MIA, salida 14-nov-2026, 7 noches, POS NYC, USD)

| Método | Precio Nov 14 | Cobertura del mes |
|---|---|---|
| Calendario nativo (1 llamada, summarizer) | *(sin dato)* / piso $977 | ❌ parcial, arranca 27-nov |
| Search completo por fecha (loop viejo) | **$781** | ✅ todas las fechas |
| **Web de ITA (referencia real)** | **$622** | ✅ mes completo desde 13-nov |

Es decir: el summarizer es lo **peor** (huecos + caro); un search completo por fecha es
**mejor** ($781, todas las fechas) pero **~20% arriba** de la web; y la web ($622) es la
más barata y completa.

### 3.3 Causa raíz — `bgProgramResponse`
Capturamos el request REAL de la web de ITA. La diferencia clave con el nuestro:

- **`session` + `bgProgramResponse`**: la llamada al calendario de la web referencia un
  **"programa en background"** de ITA — un shopping **asíncrono y exhaustivo** que barre
  todas las tarifas de la ventana. El calendario de la web **lee ese resultado**
  (`bgProgramResponse` es un token opaco enorme, atado a sesión). Nuestra llamada suelta
  al summarizer **no lo tiene** → ITA hace solo un cómputo on-the-fly limitado (~19-25
  soluciones, agrupadas cerca de la fecha ancla) → precios más altos, fechas faltantes.
- **`date` en los slices**: la web manda `date` en cada slice (ida/vuelta) como ancla;
  nosotros no. Sumarlo subió de 19 a 25 soluciones pero **no** destrabó las fechas
  baratas.

Diff resumido (nuestro request → el de la web):
- Nuestro: `slices` sin `date`, sin `session`, sin `bgProgramResponse`.
- Web: `slices` con `date`, + `session` (de un search previo), + `bgProgramResponse`
  (blob del background program). Resto igual (salesCity NYC, USD, checkAvailability
  true, maxLegsRelativeToMin 1, cabin COACH, layover 7/7, page.size 25).

### 3.4 Lo que YA probamos (todo dio el mismo resultado: ~19-25 soluciones, piso $810/$977, arranca ~2 semanas tarde)
- `page.size` 25 → 200 → **sin cambio** (`solutionCount` real = 19, no es tope de página).
- `maxLegsRelativeToMin` 1 → 2 → 3 (más escalas) → **sin cambio**.
- `checkAvailability` true → false → **sin cambio** (misma cobertura, precios day-level distintos pero igual arranca 27-nov).
- `salesCity` NYC / BUE / sin POS → **sin cambio** (no es el punto de venta).
- Aeropuertos metro (EZE,AEP → MIA,FLL,OPF) → **sin cambio**.
- `date` en los slices (como la web) → subió 19→25 soluciones pero **sigue incompleto y caro**.
- `session` de un search previo, pasada al calendario → **sin efecto** (falta el `bgProgramResponse`).
- **Verificación: NO es el parser.** Dumpeamos el dato crudo `calendar…day.minPrice`:
  ITA devuelve `None` para 13–26 nov con nuestros parámetros. El hueco es de ITA, no
  nuestro.
- **Search completo por fecha** (no summarizer): $781 con todas las fechas; probamos con
  más escalas y sin POS y **no baja de $781** (web: $622). El delta ~20% viene del
  background program.

### 3.5 Soluciones posibles (sin decidir)
1. **Volver al loop de search por fecha** (lo previo a Tanda 1): preciso ($781, todas
   las fechas) pero **lento** (N llamadas). Confiable para cotizar. El nativo se
   descarta como fuente de precio.
2. **Nativo como preview orientativo + confirmar en el click:** el nativo da una "forma"
   rápida (1 llamada) claramente etiquetada `aprox.`, y el precio real SIEMPRE sale de
   un search completo al elegir la celda. Riesgo: la forma tiene huecos y precios altos
   (engaña visualmente).
3. **Reversear el background program (`bgProgramResponse`):** replicar el flujo async de
   ITA para igualar la web ($622). **Alto esfuerzo**, frágil (token opaco atado a
   sesión), riesgo de mantenimiento. Máxima fidelidad si sale.
4. **Otra fuente para la forma del mes:** dejar ITA fuera del calendario y usar
   **Travelpayouts** (ya integrado) o **Ignav** para la "forma", confirmando el precio
   real en el click. Evita el problema de ITA por completo.

### 3.6 Nota importante sobre lo que "funcionó" en la UI
En la prueba en la app, la grilla mes×noches **se pobló** con `source: itamx + Ignav`.
Eso **enmascaró** el problema: los precios vendibles buenos venían de la **verificación
top-K con Ignav** (reales), no de ITA. La "forma del mes" de ITA que se ve de fondo
está **incompleta/cara**. O sea, el flujo de la app no se rompe (Ignav lo salva en las
celdas verificadas), pero la fuente ITA sola no es confiable.

---

## 4. Estado de decisiones

| Tema | Estado |
|---|---|
| Referencia Google Flights | ✅ **Decidido**: híbrido `gflights → SearchApi` (ya codeado, Tanda 3). |
| Calendario comparativo (config) | 🗣️ Hablado, **plan de configuración pendiente**, no codeado. |
| Fuente del calendario ITA (§3) | ⏳ **Sin decidir** (4 opciones en §3.5). |
| Orquestador único de fecha | ⏳ Pendiente (P4/P5), no ejecutado. |
| Modelo IA-ready completo | ⏳ Pendiente. |
| Deploy VM vs serverless | ⏳ Abierto (default VM). |

---

## 5. Scripts de diagnóstico (en `services/itamx-sidecar/`)
Quedaron los probes usados para esta investigación (útiles para retomar): `probe_calendar.py`
(descubre la respuesta del summarizer), `probe_pagesize.py` (barre page.size / maxLegs /
salesCity / noches). El request REAL de la web (con `bgProgramResponse`) está capturado en
el historial de la sesión — es el input para intentar la opción §3.5.3 si se prioriza.
