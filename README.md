# Cotizador de Viajes — Travel One

Herramienta **interna** para que un vendedor de la agencia arme presupuestos de
**vuelo + hotel** rápido: busca vuelos (los más baratos, con opción de "fecha más
barata" en un rango), busca hoteles con un **markup configurable** sobre la tarifa
neta, y combina lo elegido en un resumen para el cliente.

No es una OTA pública. Es de uso interno.

## Stack

- **Next.js 15** (App Router) + **TypeScript** — un solo proyecto: UI (React) y
  backend (Route Handlers) juntos.
- Las **API keys viven solo en el server** (nunca en el cliente).
- **Vitest** para tests. **Zod** para validar los inputs de las APIs.

## Integraciones

| Proveedor | Uso | Costo | Notas |
|-----------|-----|-------|-------|
| **Ignav** | Vuelos | $2 / 1.000 requests exitosos, sin rate limit | No tiene endpoint de "fecha más barata": lo resolvemos loopeando en paralelo. |
| **LiteAPI / Nuitée** | Hoteles (rates) | Gratis (uso normal) | Aplicamos **nuestro** markup sobre el neto y mostramos net/precio-cliente/ganancia. |

### Endpoints reales (verificados contra sandbox)

**Ignav** — base `https://ignav.com/api`, auth header `X-Api-Key`. El entorno
sandbox/producción lo determina la API key, no la URL.
- `POST /fares/one-way` · `POST /fares/round-trip` → `{ itineraries: [{ price:{amount,currency}, outbound/return:{segments}, ignav_id }] }`
- `POST /fares/booking-links` `{ ignav_id }` → `booking_options[].links[].url`.
  **El link de reserva NO viene en la búsqueda**: se pide aparte con el `ignav_id`.
  La app lo resuelve **on-demand** al hacer click en "Reservar" (evita requests de más).

**LiteAPI** — base `https://api.liteapi.travel/v3.0`, auth header `X-API-Key`. Flujo de 2 pasos:
1. `GET /data/hotels?countryCode&cityName&limit` → hotelIds + nombres (el nombre no
   viene en el paso de tarifas).
2. `POST /hotels/rates` `{ hotelIds, checkin, checkout, occupancies, ... }` →
   `data[].roomTypes[].rates[].retailRate.total[].amount` (= **neto**). Tomamos el neto
   más barato de cada hotel y aplicamos nuestro markup.
> Por eso la búsqueda de hoteles pide **ciudad + país (ISO-2)**, ej. `Miami` / `US`.

## Cómo correr localmente

Requisitos: Node 18+ (probado con Node 24).

```bash
npm install
cp .env.example .env.local   # y completá los valores (ver abajo)
npm run dev
```

Abrí http://localhost:3000.

> **Modo mock:** con `IGNAV_USE_MOCK=true` y `LITEAPI_USE_MOCK=true` podés probar
> toda la app **sin gastar requests pagos** ni tener las keys cargadas. Los datos son
> de prueba pero deterministas. El `.env.local` de este repo ya viene con las keys de
> **sandbox** cargadas y `USE_MOCK=false` (pega a las APIs reales de sandbox).

## Variables de entorno

Copiá `.env.example` a `.env.local`. Resumen:

| Variable | Descripción |
|----------|-------------|
| `IGNAV_ENV` | `sandbox` o `production`. Cambia la base URL usada. |
| `IGNAV_API_KEY` | API key de Ignav (se envía por header desde el server). |
| `IGNAV_BASE_URL_SANDBOX` / `IGNAV_BASE_URL_PRODUCTION` | Base URL REST (`https://ignav.com/api` en ambos; la key define el entorno). |
| `IGNAV_USE_MOCK` | `true` → usa datos de prueba, no llama a Ignav. |
| `LITEAPI_PRIVATE_KEY` | Private key de LiteAPI (sandbox, prefijo `sand_`). |
| `LITEAPI_BASE_URL` | Base URL de LiteAPI (`https://api.liteapi.travel/v3.0`). |
| `LITEAPI_USE_MOCK` | `true` → usa datos de prueba, no llama a LiteAPI. |
| `MARKUP_DEFAULT_PERCENT` | Markup por defecto (%) sobre la tarifa neta. Se puede overridear por búsqueda. |
| `DEFAULT_MARKET` | Mercado por defecto (ej. `AR`). |
| `DEFAULT_CURRENCY` | Moneda de cotización (ej. `USD`). |
| `CACHE_TTL_MINUTES` | TTL del cache de búsquedas de vuelos (15-30 recomendado). |

### Pasar de Sandbox a Producción (Ignav)

1. Poné `IGNAV_ENV=production`.
2. Cargá la `IGNAV_API_KEY` de producción.
3. Confirmá que `IGNAV_BASE_URL_PRODUCTION` apunte al endpoint correcto.
4. Poné `IGNAV_USE_MOCK=false`.

## Arquitectura

```
src/
  app/
    page.tsx                    # UI: orquesta form → vuelos → hoteles → presupuesto
    api/
      flights/route.ts          # búsqueda simple (fecha única), con cache TTL
      flights/cheapest/route.ts # loop fecha más barata (±N días, en paralelo)
      hotels/route.ts           # búsqueda de tarifas + markup
  lib/
    config.ts                   # env (switch sandbox/prod, markup default, etc.)
    cache.ts                    # cache TTL en memoria
    errors.ts                   # mapeo de errores API → mensajes claros en español
    flights/  (types, client, cheapest, mock)   # flights_client (Ignav)
    hotels/   (types, client, markup, mock)      # hotels_client (LiteAPI)
  components/                   # SearchForm, FlightResults, HotelResults, QuoteSummary
```

`flights_client` y `hotels_client` son **módulos independientes**, cada uno con sus
propios tipos. Solo dependen de `config.ts`.

### Búsqueda avanzada de aéreos (estructura tipo ITA Matrix)

El buscador de vuelos es rico en opciones y detalle (sin copiar el diseño de ITA):

- **Varios aeropuertos de ida y de vuelta**: los campos aceptan varios IATA separados
  por coma (ej. `EZE, AEP` → `MIA, FLL`). Ignav sólo acepta un aeropuerto por request,
  así que hacemos **fan-out** sobre todas las combinaciones en paralelo y **fusionamos**
  los itinerarios en una sola lista ordenada por precio.
- **Flexibilidad de días independiente en ida y vuelta**: `± días ida` y `± días vuelta`
  (0-3 cada uno). Se combina como una grilla ida × vuelta (ej. ±1/±1 = 9 combinaciones).
- **Todo en "una sola búsqueda"**: aeropuertos × fechas se disparan juntos y se fusionan.
  El form muestra cuántas consultas a Ignav va a hacer; hay un tope de 60 combinaciones
  (cada una es un request pago). Ver `src/lib/flights/multiSearch.ts`.
- **One-way y round-trip**: en round-trip se muestran **ambos tramos** (ida y vuelta),
  cada uno con sus horarios, duración y escalas. Las llegadas al día siguiente se
  marcan con `+1`.
- **Detalle por segmento** (al expandir "Ver detalle"): número de vuelo, aerolínea
  operadora, **aeronave**, duración de cada tramo, y **escalas detalladas** (aeropuerto
  y tiempo de conexión). Más equipaje incluido y aviso de autoconexión.
- **Opciones de reserva**: al expandir, se cargan on-demand todas las opciones
  (proveedor + precio + link) de `/fares/booking-links`.
- **Filtros instantáneos** (client-side, sobre los resultados ya traídos): escalas
  máximas, aerolíneas (chips), precio máximo, y orden por precio / duración / hora de
  salida. Ver `src/lib/flights/filter.ts`.
- **Opciones avanzadas de búsqueda** (van a Ignav): pasajeros por tipo (adultos, niños,
  bebés en asiento/falda), **cabina** (económica/premium/business/primera), escalas
  máximas, precio máximo, y permitir autoconexión.

> **Moneda:** Ignav **no** acepta parámetro de moneda; la define el `market` (punto de
> venta). Con `DEFAULT_MARKET=US` devuelve tarifas en **USD** de forma consistente
> (la agencia cotiza en USD). Si un vuelo llegara en otra moneda, el presupuesto no lo
> suma con el hotel automáticamente (los muestra por separado).

### Modos de búsqueda de fechas

El buscador tiene **2 modos**:

1. **Búsqueda (multi-aeropuerto + flex)** — el modo principal (`/api/flights`). Combina
   varios aeropuertos y flexibilidad de días en ida/vuelta, y fusiona todo en una lista.
   Con `± días = 0` es una búsqueda de fecha exacta.
2. **Calendario de precios** — heatmap día por día desde la fecha de ida
   (`/api/flights/calendar`, un solo aeropuerto). Verde = barato, amarillo = medio,
   rojo = caro; la celda más barata queda resaltada. Click en un día = elegís ese vuelo.
   ⚠️ Dispara una búsqueda por día (requests de Ignav).

> Existe además `/api/flights/cheapest` (ranking de fecha más barata ±N, un aeropuerto),
> que quedó como endpoint disponible aunque la UI ahora usa la búsqueda combinada.

> **¿Por qué el calendario lo hace Ignav y no LiteAPI?** LiteAPI tiene un endpoint de
> matrix (`/flights/rates/matrix`) que sería un calendario, **pero no está habilitado
> en la cuenta** (responde 403 — hay que pedirlo a soporte de LiteAPI) y además sólo
> cubre ±1-3 días. La búsqueda simple de vuelos de LiteAPI (`/flights/rates`) **sí**
> funciona y quedó documentada como alternativa futura. Para un calendario real de 30
> días, loopeamos Ignav en paralelo.

### Piezas clave

- **`lib/flights/cheapest.ts` → `findCheapestDates(client, params, rangeDays)`**:
  función independiente y testeable. Recibe el client por parámetro, genera el rango
  ±N, dispara las búsquedas en paralelo (`Promise.allSettled`), tolera fechas que
  fallan y devuelve un ranking ordenado por precio.
- **`lib/flights/calendar.ts` → `findFlightCalendar(client, params, days)`**: igual
  patrón, pero devuelve las celdas en ORDEN DE FECHA (para pintar el calendario) y
  marca la fecha/precio más barato del período.
- **`lib/pricing/markup.ts`** (compartido por hoteles y vuelos; `lib/hotels/markup.ts`
  lo re-exporta): `resolveMarkupPercent` / `resolveFlightMarkupPercent` (default de
  agencia u override) + `applyMarkup` / `breakdownFromNetGross` (net/gross/markup).
- **`lib/flights/providers/`**: capa multi-proveedor de vuelos. `ignav` es la única
  fuente RESERVABLE (`bookable:true`, con markup de vuelo). `itamx` (ITA Matrix, vía
  sidecar HTTP) y `apify-gflights` (Apify) son PRECIO DE REFERENCIA (`bookable:false`,
  mismo dato que Google Flights, no reservable, sin markup). `registry.ts` los habilita
  según `FLIGHTS_PROVIDERS`; `aggregate.ts` abanica la búsqueda sobre varios y
  `runMultiSearch` deduplica por firma de itinerario + proveedor. Las fuentes de
  referencia solo se consultan en búsquedas simples (control de costo/latencia).
- **`lib/cache.ts`**: cache TTL para no repetir requests pagos de Ignav.
- **`lib/errors.ts`**: traduce `email_not_verified`, rate limit, etc. a mensajes
  entendibles para el vendedor.

## Tests

```bash
npm test          # corrida única
npm run test:watch
```

Cubren: el loop de fecha más barata (ranking, paralelismo, tolerancia a fallos,
round-trip), el cálculo de markup, el markup de vuelos (`lib/flights/pricing.ts`), el
mapeo de errores, el parser de Ignav y los mappers de las fuentes de referencia
(`providers/itamx`, `providers/apify`), más la fusión/dedupe multi-proveedor.

## Estado / próximos pasos

Implementado y **verificado contra las APIs reales de sandbox**:

- ✅ Vuelos punta a punta (fecha única, one-way y round-trip) contra Ignav.
- ✅ Link de reserva real resuelto on-demand (`/fares/booking-links`).
- ✅ **Búsqueda avanzada de fechas**: fecha exacta, ±días (más barata) y **calendario
  de 30 días** (heatmap de precios) con Ignav.
- ✅ Loop de fecha más barata (en paralelo, tolerante a fallos).
- ✅ Hoteles con LiteAPI (flujo de 2 pasos, nombres reales) + markup y desglose
  net / precio-cliente / ganancia, con override por búsqueda.
- ✅ Resumen del presupuesto en pantalla.
- ✅ Tests básicos + manejo de errores en español.

Pendiente (fuera de alcance por ahora):

- ⏳ **Export del presupuesto a PDF / HTML copiable.**
- ⏳ `prebook` / `book` de hoteles (reserva real).
- ⏳ Autenticación de vendedores / multiusuario / persistencia en base de datos.
- ⏳ Pasar Ignav a **producción** cuando aprueben el acceso (solo cambiar
  `IGNAV_ENV=production` y la `IGNAV_API_KEY`).
```
