# Plan — Calendario NATIVO de ITA Matrix (mes × noches en 1 llamada)

> Hallazgo de sesión (2026-08-29): **ITA Matrix SÍ tiene calendario de mes nativo.**
> Lo usa su propia web ("See calendar of lowest fares") y corre sobre el **mismo
> endpoint y la misma API key pública que itamx YA usa** — solo cambia el body del
> request. itamx no lo implementa (por eso creíamos que ITA no tenía calendario y
> loopeábamos 30 búsquedas). Esto es **replicable desde nuestro sidecar, sin cuenta,
> sin login, sin muro anti-bot**, y devuelve un mes entero (o mes × rango de noches)
> en **una sola llamada** → baja latencia real.
>
> **No implementar todavía.** Este doc deja la receta + el diseño para ejecutar.
> Corrige lo que decía la sección de ITA en `AUDITORIA-TECNICA-PRE-IA.md` y el "±2"
> que se había concluido antes (ese límite es SOLO del modo de fecha exacta).

---

## 1. Qué se descubrió y cómo (evidencia)

- La web `matrix.itasoftware.com` tiene un selector de modo de fecha con dos opciones:
  **"Search exact date"** y **"See calendar of lowest fares"**.
- El modo calendario cambia el formulario a **Start Date + Duration (nights)** (el
  modelo "mes × noches").
- Se corrió en vivo (EZE→MIA, salida 2026-10-13, duración 7-10 noches) y devolvió un
  **calendario mensual real** de precio más bajo por fecha de salida. Muestra capturada
  (en ARS porque no se fijó Sales City):
  `24-oct 2.566.306 · 30-oct 2.240.649 · 31-oct 1.841.088 · 1-nov 2.074.215 · 2/3-nov 1.767.185 ARS`.
- Se capturó el **request exacto** desde el cliente. Corre sobre
  `POST https://content-alkalimatrix-pa.googleapis.com/batch` → método interno
  **`/v1/search`** — el **mismo** que usa `itamx/client.py`. Auth = la misma API key
  pública `AIza…` embebida en la página (sin OAuth, sin cookies, sin anti-bot).
- Método de descubrimiento: inspección del tráfico de la web de ITA (equivalente a
  DevTools → Network). En Chrome real: DevTools → Network → filtro `batch` → correr el
  modo calendario → leer el body del request.

**Conclusión:** el famoso límite **±2 días** aplica SOLO al modo de fecha exacta
(`specificDatesSlice.dateModifier`, que es lo que itamx manda). El **modo calendario usa
un rango `startDate`/`endDate`** sin ese tope → mes entero en una llamada.

---

## 2. La receta exacta (request capturado)

`POST /v1/search` (envuelto en el multipart/batch que ya arma `itamx/client.py`), con
este body JSON interno:

```json
{
  "name": "calendar",
  "summarizerSet": "calendarRoundTrip",
  "summarizers": [
    "calendar",
    "overnightFlightsCalendar",
    "itineraryStopCountList",
    "itineraryCarrierList",
    "currencyNotice"
  ],
  "inputs": {
    "slices": [
      { "origins": ["EZE"], "destinations": ["MIA", "OPF"],
        "filter": { "warnings": { "values": [] } }, "selected": false },
      { "origins": ["MIA", "OPF"], "destinations": ["EZE"],
        "filter": { "warnings": { "values": [] } }, "selected": false }
    ],
    "startDate": "2026-10-13",
    "endDate":   "2026-11-13",
    "layover":   { "min": 8, "max": 8 },
    "pax":       { "adults": 1 },
    "page":      { "size": 25 },
    "cabin": "COACH",
    "sorts": "default",
    "sliceIndex": 0,
    "maxLegsRelativeToMin": 1,
    "changeOfAirport": true,
    "checkAvailability": true,
    "firstDayOfWeek": "SUNDAY",
    "internalUser": false
  }
}
```

### Qué significa cada campo clave

| Campo | Significado | Nota para nosotros |
|---|---|---|
| `summarizers: ["calendar", …]` | Pide el resumen de **precio por fecha** (la grilla) | **Esto es lo que itamx NO pide.** El diferenciador. |
| `summarizerSet: "calendarRoundTrip"` | Preset de summarizers del modo calendario round-trip | Para one-way habría un `calendarOneWay` (verificar). |
| `name: "calendar"` | Nombre lógico de la operación | — |
| `inputs.startDate` / `endDate` | **Ventana de fechas de salida** (acá ~1 mes) | **Sin límite ±2.** El mes entero en 1 llamada. |
| `inputs.layover: {min, max}` | **Duración de la estadía en noches** | **`min ≠ max` = RANGO de noches → mes × noches nativo.** |
| `inputs.slices` | Ida y vuelta (origins/destinations, multi-aeropuerto OK) | Igual formato que `Slice.to_payload()` de itamx. |
| `pax`, `cabin`, `page.size` | Pasajeros, cabina, tope de página | `cabin` usa `COACH/PREMIUM-COACH/BUSINESS/FIRST` (igual que hoy). |
| `sorts: "default"` | ITA no acepta `price` en sort (ya sabido) | Ordenar client-side. |

> **Ojo POS/moneda:** el request capturado no llevaba `currency`/`salesCity` (por eso
> volvió en ARS). El `MatrixClient.search()` de itamx ya sabe pasar `currency` y
> `sales_city`; hay que reusar esa vía para forzar USD + POS, igual que hoy.

---

## 3. El único dato pendiente (se resuelve en 5 min)

Falta la **forma exacta de la RESPUESTA** del summarizer `calendar` (cómo vienen los
precios por fecha). No se pudo capturar en la sesión (el transporte gapi oculta la
respuesta al cliente), pero se resuelve trivialmente **mandando el request nosotros
mismos** (con el `MatrixClient` o `httpx`) y volcando el JSON. Sabemos que existe porque
la web lo renderiza: precio más bajo por fecha de salida (+ flag de vuelos nocturnos del
summarizer `overnightFlightsCalendar`).

**Acción concreta al ejecutar:** script de 10 líneas que arma este body y hace el POST
al endpoint, imprime `result.calendar` (o como se llame la clave) y de ahí se define el
parser.

---

## 4. Diseño del endpoint `/calendar-native` (sidecar itamx)

**Objetivo:** reemplazar el loop de 30 llamadas (`services/itamx-sidecar/main.py` →
`/calendar`, `ThreadPoolExecutor` 1 búsqueda por día) por **1 sola llamada** al modo
calendario nativo.

### 4.1 En el sidecar Python (`services/itamx-sidecar/main.py`)

- Nuevo endpoint `POST /calendar-native` (o reescribir `/calendar` detrás de un flag).
- Request: `{ origin, destination, startDate, endDate (o windowDays), nightsMin, nightsMax, cabinClass, adults, currency, salesCity }`.
- Implementación: como `itamx.client.MatrixClient` no expone el modo calendario, hay dos
  caminos:
  1. **Request crudo** reusando el multipart de itamx: importar los helpers
     `_multipart_request` / `_post_batch` (o replicar el POST con `httpx`) y mandar el
     body de §2. Es la vía más directa (no depende de que itamx agregue soporte).
  2. **Extender `MatrixClient`** con un método `search_calendar(...)` (fork o PR upstream
     a `yogevkr/itamx`). Más limpio a largo plazo.
- Mapear `nightsMin/nightsMax` → `layover: {min, max}`, `startDate/endDate` → ventana,
  y forzar `currency`/`sales_city` como hoy.
- Parsear el summarizer `calendar` → filas `{ departureDate, nights, price, currency }`
  (mismo shape `DiscoveryPriceRow` que ya consume el TS).

### 4.2 En el lado TypeScript

- Nuevo provider helper `providers/itamxCalendarNative.ts` (o método en
  `itamxCalendar.ts`) que llame a `/calendar-native` y devuelva `DiscoveryPriceRow[]` /
  `FlightCalendarResult` — **misma interfaz que hoy**, así el cambio es transparente.
- En `discovery/route.ts` (modo mes) y `calendar/route.ts`: preferir el sweep **nativo**
  de itamx (1 llamada) por sobre el loop actual. Encaja en la cascada por capacidad ya
  existente; declarar la capability `priceCalendar`/`nativeMatrix` real de itamx.
- Cache: TTL de referencia (`agency.cacheTtlMs * 3`) como el resto.

### 4.3 Latencia esperada

- Hoy: modo mes = **30+ llamadas** a ITA (o el sweep por noche) → minutos.
- Con esto: **1 llamada** que cubre la ventana completa (mes × rango de noches).
  Falta medir el tiempo real de esa 1 llamada (ITA calendario suele ser más rápido que
  una búsqueda de itinerarios completa porque es un resumen), pero pasa de N a 1.
- Para UX instantánea: combinar con **precálculo + cache** de rutas top (cron), como se
  anotó en la auditoría.

---

## 5. Impacto en la arquitectura y en la decisión Google Flights

- **Calendario/mes×noches:** ITA nativo pasa a ser una fuente **rápida, confiable y sin
  muro**. Esto puede **sacar a Google Flights del camino crítico del calendario** — GF se
  reserva para búsqueda puntual/comparación de precio, donde sigue el tema del muro
  (proxy o API paga, ver conversación previa).
- **Corrige la auditoría:** la sección de ITA de `AUDITORIA-TECNICA-PRE-IA.md` decía
  "ITA no tiene calendario de mes nativo / ±2 / lento". Queda corregido: **sí lo tiene**,
  vía el summarizer `calendar` con `startDate/endDate` + `layover(min,max)`.
- **Provider-agnóstico:** el dato sale normalizado a `DiscoveryPriceRow`, listo para el
  motor único de calendario de `PLAN-CALENDARIO.md` y para la capa de IA (datos con
  fuente + moneda normalizada).

---

## 6. Próximos pasos (en orden, sin ejecutar aún)

1. **Confirmar la respuesta:** script mínimo que manda el body de §2 al endpoint y vuelca
   el JSON del summarizer `calendar` (define el parser + valida que respeta `currency`).
2. **Verificar variantes:** `layover.min ≠ max` (rango de noches en 1 call) y `calendarOneWay`
   (modo solo-ida), y el efecto real de `salesCity`/`currency` en el POS.
3. **Medir latencia** de esa 1 llamada para 30/60 días.
4. **Implementar** `/calendar-native` en el sidecar (§4.1) + helper TS (§4.2).
5. **Cablear** en `discovery`/`calendar` routes detrás de la cascada por capacidad;
   dejar el loop viejo como fallback.
6. (Opcional) **Precálculo + cache** de rutas top para UX instantánea.

## Pendiente aparte (de la charla previa, sigue interesando)
- **A — `dateModifier ±2` (modo exacto):** matriz fina 5×5 ida×vuelta en 1 llamada. Queda
  **casi obsoleto** para el calendario dado este hallazgo, pero sirve para refine puntual
  de ±1/±2 días sobre una fecha elegida.

---

### Referencias de código
- Endpoint/mecanismo ITA: `services/itamx-sidecar/.venv/Lib/site-packages/itamx/client.py`
  (`BATCH_URL`, `_multipart_request`, `_post_batch`, `search`), `keyfetch.py` (key pública).
- Loop actual a reemplazar: `services/itamx-sidecar/main.py` (`/calendar`),
  `src/lib/flights/providers/itamxCalendar.ts` (`itamxDurationSweep`, `itamxCalendar`).
- Consumo TS: `src/app/api/flights/discovery/route.ts`, `src/app/api/flights/calendar/route.ts`.
