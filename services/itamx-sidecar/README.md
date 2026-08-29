# itamx sidecar

Servicio HTTP que expone **itamx (ITA Matrix)** al cotizador como fuente de
**precio de referencia** de vuelos (mismo dato que Google Flights; **NO reservable**).

El cotizador (Next.js) le pega por HTTP; ver `src/lib/flights/providers/itamx.ts`.

Usa itamx como **librería** (`itamx.client.MatrixClient`), no el CLI. Ventaja clave:
la librería core soporta **`currency` y `sales_city`** (punto de venta) — cosa que el
CLI `flex` NO exponía. Por eso el `/search` y el `/calendar` salen en USD y respetan
el POS configurado (`ITAMX_SALES_CITY`).

> **Latencia:** ITA Matrix es lento — ~40-55s por fecha (lo pone Matrix, no el código).
> Las búsquedas de un calendario corren en paralelo (`ITAMX_CAL_WORKERS`, default 8),
> así 8 fechas ≈ una tanda. itamx es **opt-in**; el cotizador cachea (TTL largo) y
> tolera timeouts sin romper.

## Instalar y correr

itamx entra como dependencia del proyecto (`pyproject.toml`, desde git). `uv run`
la resuelve sola (la 1ª vez baja Python 3.12 + itamx).

```bash
# Desde services/itamx-sidecar/
uv run python main.py
# Escucha en http://127.0.0.1:8790
```

> **Atajo:** `npm run dev:all` (desde la raíz del proyecto) levanta el sidecar **y**
> el dev server de Next juntos, en una terminal, y cierra ambos con Ctrl+C. Ya
> cablea itamx real (`ITAMX_USE_MOCK=false` + `ITAMX_BASE_URL`). Si `uv`/itamx no
> están instalados, el sidecar no arranca pero Next sigue funcionando (Ignav/hoteles).

En el cotizador, apuntá la variable de entorno y habilitá el proveedor:

```bash
# .env.local
ITAMX_BASE_URL=http://127.0.0.1:8790
ITAMX_USE_MOCK=false
FLIGHTS_PROVIDERS=ignav,itamx
```

## Endpoints

- `GET /health` → `{ ok, itamx, mode: "library" }`
- `POST /search` → recibe el `FlightSearchParams` (con `salesCity`) y devuelve
  `{ itineraries: [...] }` en el contrato limpio que consume `mapItamxItems`.
- `POST /calendar` → `{ origin, destination, startDate, days, cabinClass, maxStops,
  stayDays, adults, currency, salesCity }` → `{ days: [{date, price, currency, carrier}] }`.
  Una búsqueda Matrix por fecha, en paralelo. Lo consume `providers/itamxCalendar.ts`.

Ejemplo:

```bash
curl -s -X POST http://127.0.0.1:8790/search \
  -H "Content-Type: application/json" \
  -d '{"origin":"EZE","destination":"MIA","departureDate":"2026-09-10","adults":1,"cabinClass":"economy","currency":"USD"}'
```

## Variables de entorno del sidecar

| Var | Default | Descripción |
|-----|---------|-------------|
| `ITAMX_BIN` | `itamx` | Ruta al ejecutable de itamx |
| `ITAMX_SIDECAR_PORT` | `8790` | Puerto del sidecar |
| `ITAMX_TIMEOUT_S` | `75` | Timeout por búsqueda (segundos) |

El **punto de venta** (sales city) no se configura en el sidecar sino en el
cotizador (`ITAMX_SALES_CITY`, se envía en cada `POST /search` como `salesCity` y
el sidecar lo traduce a `--sales-city`). Cambia la región de tarifas: p. ej.
`ITAMX_SALES_CITY=NYC` devuelve tarifas de USA (suelen ser más baratas).

## Notas

- Si la CLI `itamx` no está en el PATH, `/search` responde `200` con
  `{ "itineraries": [], "error": "..." }`; el cotizador lo tolera (proveedor sin
  resultados) y sigue mostrando Ignav.
- itamx **no reserva**: los resultados son solo comparativos (el cotizador los
  marca `bookable:false`).
- itamx entrega el tramo (slice) con endpoints/horarios/duración a nivel tramo y
  `flights` (designadores); el detalle por hop solo aparece con `--detail` (round
  trips extra). El sidecar representa cada tramo como un segmento + `stops`.
