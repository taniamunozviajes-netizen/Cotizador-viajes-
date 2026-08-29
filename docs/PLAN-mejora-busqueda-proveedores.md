# Plan de implementación — Mejorar la búsqueda (proveedores): mejores precios y tiempos de respuesta

> Documento de planificación. No incluye cambios de código todavía.
> Contexto obtenido del grafo del proyecto (`graphify`) + research web (agosto 2026).
> **LiteAPI queda fuera de este plan** (en proceso de alta self-service mayorista; no se cuenta con ella por ahora).

---

## 1. Estado actual (lo que ya tenemos)

El Cotizador **ya tiene una capa multi-proveedor de vuelos** bien armada. Vale la pena partir de ahí y no reinventarla:

| Pieza | Archivo | Rol hoy |
|-------|---------|---------|
| Registro de proveedores | [registry.ts](src/lib/flights/providers/registry.ts) | Traduce `FLIGHTS_PROVIDERS` → lista de `FlightProvider`. Ignav siempre presente. |
| Agregador | [aggregate.ts](src/lib/flights/aggregate.ts) | Abanica el `search` en paralelo, cachea por proveedor (TTL corto reservable / largo referencia), tolera fallos (`allSettled`). |
| Ignav (reservable) | [client.ts](src/lib/flights/client.ts) | Única fuente **reservable** (`bookable:true`), con markup. Resuelve el link de reserva **on-demand** vía `/fares/booking-links`. |
| ITA Matrix (referencia) | [itamx.ts](src/lib/flights/providers/itamx.ts) | Sidecar HTTP Python. Precio de referencia (`bookable:false`), sin markup. **Lento: 25–55 s** (timeout defensivo 80 s). |
| Google Flights vía Apify (referencia) | [apify.ts](src/lib/flights/providers/apify.ts) | Scraper pago (~$1/1k). Precio de referencia, `bookable:false`, **sin links de reserva**. |
| Config | [config.ts](src/lib/config.ts) | `FLIGHTS_PROVIDERS`, keys, markup, TTL, `ITAMX_SALES_CITY` (POS). Todo por **env**. |

**Diagnóstico — dónde duele:**

1. **Costo y latencia del calendario/fecha-más-barata.** El heatmap de 30 días y el `±N días` loopean **Ignav en paralelo** = 1 request pago por día/combinación. Es la parte más cara y más lenta.
2. **Apify como "segunda opinión" de Google Flights es cara y ciega a links.** Paga ~$1/1k, tarda, y **no trae el link de reserva** (para eso solo tenemos Ignav).
3. **ITA Matrix es muy lento** (sidecar de 25–55 s): solo sirve en búsqueda simple, no en fan-out.
4. **No hay "buscador de links de reserva" fuera de Ignav.** Si el cliente quiere reservar un itinerario que vio en Google Flights, hoy no tenemos de dónde sacar el link salvo que Ignav lo tenga.
5. **Toda la configuración es por `.env`.** No hay panel visual para prender/apagar proveedores, ajustar markup o ver salud/latencia.

La buena noticia: la abstracción `FlightProvider` + `registry` + `aggregate` está pensada exactamente para enchufar un proveedor nuevo sin tocar el resto. El plan se apoya en eso.

---

## 2. Research de precios — APIs de vuelos (agencia / API / self-service)

Panorama a agosto 2026 (ver Fuentes al final). Lo relevante para una agencia que **cotiza** y necesita **links/reserva**:

| Proveedor | Modelo | Costo aprox. | ¿Reservable? | ¿Links de reserva? | Notas para nosotros |
|-----------|--------|--------------|--------------|--------------------|---------------------|
| **Ignav** (actual) | API self-service | **$2 / 1.000** requests OK, sin rate limit | ✅ Sí | ✅ On-demand | Ya integrado. Muy barato. Base del negocio. |
| **Apify google-flights** (actual) | Scraper pago | **~$1 / 1.000** | ❌ No | ❌ No | Precio de mercado (Google Flights) pero caro por búsqueda y sin links. |
| **Duffel** | API self-service moderna | **$3 / orden** confirmada + $0.005/búsqueda excedente (ratio 1500:1) | ✅ Sí | ✅ Sí (NDC/OTA) | Búsqueda casi gratis si el ratio búsqueda→reserva es sano. Alternativa/fallback reservable seria. |
| **Amadeus Self-Service** | API self-service | Usage-based (90% dto. en búsquedas si reservás) | ✅ Sí | Parcial | ⚠️ **El sandbox self-service cerró en jul-2026**; migración incierta. No apostar. |
| **Kiwi Tequila** | API mayorista | Rev-share | ✅ Sí | ✅ Sí | ⚠️ **Cerrado a nuevos devs desde ago-2026.** Descartado. |
| **Travelpayouts / Skyscanner** | Afiliación | Gratis / rev-share | ❌ No (afiliado) | ✅ Deep-links afiliados | Sirve como **fuente de links** de referencia y hasta monetización, no para emitir. |
| **Google Flights (API interna, reverse-eng)** | No oficial | **$0** (self-host) | ❌ No | ✅ Sí (resuelve ofertas/URLs) | El foco de este plan: mismo dato que Google Flights, gratis, con links. Riesgo anti-bot/ToS. |

**Conclusiones del research:**

- El **eje reservable** hoy es Ignav y está bien elegido por costo. **Duffel** es el mejor "plan B" reservable si algún día Ignav falla o falta cobertura (búsqueda barata, links NDC).
- **Amadeus y Kiwi salen del tablero en 2026** (cierres). No construir sobre ellos.
- Para lo que pedís —**Google Flights como motor de referencia + buscador de links**— la opción más costo-efectiva **no es un scraper pago (Apify)** sino la **API interna de Google Flights reverse-engineered**, que es gratis, más rápida que scrapear HTML y —en algunos proyectos— **resuelve los links de reserva**.

---

## 3. Análisis de los 3 proyectos de GitHub + comparación con el scraper (Apify)

Todos apuntan a lo mismo (datos de Google Flights sin API oficial) pero por caminos distintos:

### 3.1 `punitarani/fli` — Python/TS, API interna reverse-engineered
- **Cómo obtiene datos:** habla **directo con la API interna de Google Flights** (reverse-engineering del protobuf), **no scrapea HTML**. Más rápido y menos frágil ante cambios de UI.
- **Stack:** Python (Pydantic) + **port 1:1 en TS/JS (`fli-js` en npm)** + servidor MCP. Licencia **MIT**.
- **Features:** one-way / round-trip / multi-city, filtros (cabina, horarios, aerolíneas, alianzas, escalas), **calendario de precios (`fli dates`)**, orden por precio/duración/hora, rate-limiting + reintentos, locale (moneda/idioma/país).
- **Madurez:** ~3.1k ⭐, activo.
- **Para nosotros:** el **más fácil de enchufar** — ya corremos itamx como sidecar Python; fli entra con el **mismo patrón**. Su `dates` reemplaza el loop caro del calendario.

### 3.2 `nas-/google-flights-rs` (gflights) — Rust async, API interna
- **Cómo obtiene datos:** mismos endpoints internos que la web de Google Flights (reverse-eng), no scraping.
- **Stack:** Rust (tokio) + bindings Python (PyO3/Maturin). CLI + **servidor MCP**.
- **Features clave para vos:** **resuelve ofertas y URLs de reserva** (aerolínea/OTA) ✅, **price graph** por rango de fechas, **matriz ida×vuelta**, multi-aeropuerto (hasta 7), filtros de escalas/alianzas, CO₂.
- **Anti-bot de fábrica:** rate-limiter token-bucket (10 req/s config.), back-off exponencial, detección de 429, **rotación de User-Agent**, **soporte de proxy (HTTP/HTTPS/SOCKS5)**.
- **Para nosotros:** es el que **mejor cubre "buscador de links de reserva"** + confiabilidad. Costo: compilar/operar un sidecar Rust.

### 3.3 `MikkoParkkola/trvl` — Go, meta-router de viajes
- **Qué es:** MCP "todo-en-uno" (vuelos Google/Kiwi/Skiplagged fusionados, trenes/buses/ferries EU, hoteles, awards). Un solo binario Go.
- **Cómo evita bots:** **reutiliza sesiones del browser** (lee cookies del Keychain/Chrome headless) en vez de keys.
- **Ideas de arquitectura muy buenas para copiar:** queries concurrentes por proveedor con **timeout individual**, **status tipado** en vez de resultado vacío cuando una fuente falla, **circuit-breaker** + dashboard de éxito/latencia.
- ⚠️ **Licencia PolyForm Noncommercial**: personal gratis, **comercial €500/mes**. Para uso de agencia (comercial) es un **bloqueante de licencia**. → **No integrar como dependencia; sí robar los patrones** (circuit-breaker, status tipado, observabilidad por proveedor).

### 3.4 Comparación directa (los 3 repos vs. el scraper Apify actual)

| Criterio | Apify (actual) | fli (Python/TS) | gflights-rs (Rust) | trvl (Go) |
|----------|----------------|-----------------|--------------------|-----------|
| Método | Scraping HTML pago | **API interna** | **API interna** | Multi-fuente + cookies browser |
| Costo | ~$1/1k | **$0** | **$0** | $0 (pers.) / €500/mes comercial |
| Velocidad | Lenta | **Rápida** | **Rápida** | Media (concurrente) |
| Links de reserva | ❌ | Parcial | ✅ **Sí** | ✅ Sí (handoff) |
| Calendario/matriz nativo | ❌ | ✅ (`dates`) | ✅ (graph + matriz) | ✅ |
| Anti-bot incluido | ✅ (lo maneja Apify) | Básico | ✅ **Proxy+UA+rate-limit** | ✅ (cookies) |
| Encaje con el repo | Ya está | **Altísimo** (sidecar Py como itamx) | Alto (sidecar) | Bajo (licencia) |
| Licencia | — | **MIT** | Open (verificar) | ⚠️ Noncommercial |
| Riesgo | ToS gris, costo | Google puede romper el protocolo; IP/anti-bot | Íd. + build Rust | Licencia comercial |

**Veredicto de la comparación:**

- **Apify sale como fuente primaria de Google Flights**: pagás por algo que fli/gflights hacen gratis, y encima no te da links. Se puede **mantener como fallback opcional** (cuando la API interna esté bloqueada por anti-bot), no como default.
- **Recomendado: `gflights-rs` (o `fli`) como sidecar propio**, exponiendo el mismo contrato HTTP que ya usa itamx. Reemplaza a Apify como "segunda opinión Google Flights", **suma calendario/matriz baratos** y **destraba el buscador de links de reserva** para itinerarios no-Ignav.
- **De trvl: no la dependencia (licencia), sí los patrones** de resiliencia (circuit-breaker, status por proveedor, dashboard de latencia) → alimentan el punto 5 (apartado visual) y la Fase 3.

> **Decisión pendiente para vos (te doy recomendación):**
> - **Opción A — `fli` (Python):** menor fricción, ya tenemos sidecar Python (itamx), MIT, tiene calendario. **Recomendada para arrancar rápido.**
> - **Opción B — `gflights-rs` (Rust):** mejor para links de reserva + anti-bot con proxy, pero suma un runtime Rust. **Recomendada si el "buscador de links" es prioridad #1.**
> Sugerencia: **arrancar con `fli`** para precio+calendario, y **evaluar `gflights-rs`** cuando ataquemos links de reserva a escala (Fase 2).

---

## 4. Cómo esto mejora precios y tiempos de respuesta

| Problema hoy | Cambio propuesto | Efecto |
|--------------|------------------|--------|
| Calendario/±días loopea Ignav (N requests pagos, lento) | Usar `price graph`/`dates` del sidecar Google Flights (1–2 llamadas gratis) para la **forma** de precios; confirmar con Ignav **solo la fecha elegida** | **↓ costo** (de N pagos a ~1 confirmación) y **↓ latencia** del heatmap |
| Apify caro y sin links | Sidecar Google Flights gratis con **links de reserva** | **↓ costo** referencia + nueva capacidad de links |
| ITA Matrix 25–55 s bloquea | Timeout por proveedor + `Promise.race` de "primeros resultados"; ITA queda como enriquecimiento tardío/opt-in | **↓ latencia percibida** |
| Sin visibilidad de qué proveedor tarda/cuesta | Métricas por proveedor (latencia, hit-rate, error) | Decisiones de config informadas |
| Re-búsquedas repetidas | Afinar TTL por tipo (ya existe) + **cache del price-graph** | **↓ costo** y **↓ latencia** |

---

## 5. Apartado visual — Panel de configuración de proveedores (lo que pediste "extra")

Hoy todo se configura por `.env` (`FLIGHTS_PROVIDERS`, markup, `ITAMX_SALES_CITY`, TTLs). Propuesta: una **página interna `/configuracion`** (solo para la agencia) que exponga esto de forma visual y, opcionalmente, **persistida en server** (archivo/DB) para no editar env y reiniciar.

**Secciones del panel:**

1. **Proveedores de vuelos (cards ordenables):** una card por proveedor con
   - Toggle **on/off** (escribe el orden de `FLIGHTS_PROVIDERS`), **drag** para reordenar.
   - Badge **Reservable / Referencia** y **Mock on/off**.
   - **Salud en vivo:** latencia media, % de éxito, último error, estado circuit-breaker (semáforo verde/amarillo/rojo).
   - Costo estimado por 1.000 búsquedas (informativo).
2. **Markup y negocio:** slider/inputs de `MARKUP_FLIGHTS_PERCENT` y `MARKUP_DEFAULT_PERCENT` (hoteles, a futuro), `DEFAULT_MARKET`, `DEFAULT_CURRENCY`.
3. **Punto de venta (POS) de ITA Matrix:** selector de `ITAMX_SALES_CITY` (ej. NYC = tarifas USA) con explicación de por qué cambia el precio.
4. **Rendimiento/costo:** `CACHE_TTL_MINUTES` (reservable/referencia por separado), tope de combinaciones del fan-out (hoy 60), timeout por proveedor.
5. **Buscador de links de reserva:** qué proveedor resuelve links para itinerarios no-Ignav (Ignav / gflights / Duffel) y toggle para habilitarlo en la UI de resultados.
6. **Diagnóstico:** botón "probar proveedor" (búsqueda de humo EZE→MIA) que muestra latencia y una muestra de resultados; y el mock global.

**Diseño:** reutiliza el sistema monocromático de `Desing/` ya portado (tokens + tema claro/oscuro). Cards con estados, badges y semáforos; nada de dependencias nuevas de UI.

**Nota técnica:** para persistir sin reiniciar, `config.ts` pasaría a leer *primero* un override guardado en server y *luego* el `.env` como fallback. Es un cambio acotado y compatible con lo actual.

---

## 5.bis Búsqueda de fechas: exploración vs confirmación (top-K y reconciliación)

Esta sección resuelve la pregunta clave: **con qué proveedor se busca la "fecha más barata del mes" y por qué no alcanza con confirmar una sola fecha.**

### La idea central

"La fecha más barata del mes" **no es un dato, es una hipótesis.** Hay dos precios que **no** son el mismo:

- **Precio de referencia** (ITA / price-graph de Google Flights) → sirve para *analizar*.
- **Precio reservable real** (Google Flights/OTA/aerolínea) → **suele ser más barato** y está en otro lado (por eso hoy se cierra la reserva en Google Flights/Skyscanner, no en la herramienta de análisis).

Por eso el sistema no promete "esta es LA más barata". Hace algo más honesto y más barato: **produce pocas hipótesis buenas gratis, confirma las que importan contra varias fuentes, y marca cuando no coinciden.**

### Rol de cada proveedor en la búsqueda de fechas

| Etapa | Proveedor | Costo | Rol |
|-------|-----------|-------|-----|
| **Explorar (rápido)** | **Google Flights (API interna)** | $0 | Dibuja el mes entero (price-graph) en 1-2 llamadas. Default. |
| **Explorar (profundo)** | **ITA Matrix** | $0 (sidecar) | **Modo experto opt-in**: routing complejo, multi-aeropuerto, control de POS/`salesCity`, o cuando el precio rápido huele raro. Es el lugar que hoy ocupa en el workflow manual (se arranca por ITA para analizar). |
| **Confirmar (preciso)** | **Ignav** (+ links de Google Flights, + Duffel a futuro) | ~$0.002/req | Confirma el precio **reservable** con markup y link, sólo sobre los candidatos elegidos. |

> **Qué pasa con ITA Matrix:** no se elimina, se **reubica**. Deja de competir por velocidad (que siempre pierde contra el graph) y se queda con lo que nadie más hace bien: routing avanzado y el truco de POS. Pasa a ser el **explorador profundo/experto**, no una segunda opinión lenta en la búsqueda simple.

### El flujo en 4 etapas

1. **Explorar barato** el mes con Google Flights (y ITA si el caso lo pide). Salida: heatmap + **lista de candidatos** (los K días/opciones más prometedores), NO un único ganador.
2. **Confirmar el top-K** (3-5), no uno solo, contra **varias fuentes reservables**. Costo bajo (≈5 requests vs 30 del loop actual). Gana el más barato reservable de verdad.
3. **Reconciliar y mostrar el desacuerdo.** Si el graph decía $480 y lo reservable da $610, se marca en **rojo "revisar"** en vez de esconderlo. Es la misma señal que hoy hace desconfiar y buscar a mano — automatizada.
4. **Elegir el adecuado** (humano hoy, IA mañana) entre los confirmados: precio *y* horario *y* escalas *y* riesgo (self-transfer). El más barato no es siempre el "más adecuado".

### Casos donde NO se encuentra exactamente la más barata (y su solución)

| # | Caso | Por qué pasa | Solución |
|---|------|--------------|----------|
| A | El día más barato del graph no es el más barato reservable | El price-graph da un precio *indicativo*; al reservar cambia o no está | Confirmar el **top-K** (3-5), no 1 sola fecha. |
| B | La tarifa más barata está en una OTA que Ignav no indexa | Ignav ≠ universo de OTAs de Google Flights | **Resolver links desde Google Flights** (gflights-rs devuelve ofertas/URLs); mostrar Ignav y GF lado a lado, gana el más barato. |
| C | El precio del mes está viejo/cacheado | Los graphs van con retraso vs disponibilidad real | Marcar precios de exploración como **"estimado"** hasta confirmar; TTL corto; nunca vender sobre el graph. |
| D | POS / mercado / moneda cambian la tarifa | ITA con `salesCity` da tarifas distintas; Ignav cotiza por su `market` | Mantener el **mismo POS** en explorar y confirmar; si difieren, avisar. ITA es la herramienta para el control fino de POS. |
| E | Ruta compleja que sólo ITA arma | Multi-aeropuerto, routing raro, escalas a mano | Dejar ITA como **explorador profundo opt-in**; el graph rápido no reemplaza su routing. |
| F | La "más barata" es self-transfer / hidden-city / vuelos separados | Precio bajo pero riesgoso, no es un ticket único | Usar el flag `requiresSelfTransfer` (ya existe): **marcarlo**, no ocultarlo; decide la persona/IA. |
| G | El asiento barato se vende entre explorar y reservar | Pasa el tiempo | Confirmar rápido, **re-confirmar al reservar**, mostrar timestamp del precio. |
| H | El día más barato no es el "más adecuado" | El graph da 1 precio/día y esconde horario/escalas/aerolínea | El graph es **input de una decisión, no la decisión**: criterio humano/IA elige el adecuado entre los confirmados. |
| I | Multi-pax / infantes cambian el ranking | El graph suele ser por adulto | Confirmar el top-K **con la composición real de pasajeros**. |

> **Honestidad de diseño:** ningún sistema automático garantiza SIEMPRE la más barata exacta (sobre todo por A-D). Lo que sí garantiza este diseño: explorar gratis, confirmar los mejores pocos contra varias fuentes, y **avisar cuando las fuentes no coinciden** en vez de mentir un número. Es mejor que el loop actual y es la base sobre la que la IA razona.

---

## 6. Plan por fases (incremental, cada fase deja algo usable)

### Fase 0 — Preparación (bajo riesgo) — ✅ HECHA
- ✅ Contrato HTTP del sidecar Google Flights definido (`POST /search` + `POST /price-graph`), estilo itamx. Ver [services/gflights-sidecar/README.md](services/gflights-sidecar/README.md).
- ✅ Motor elegido: **fli** (Python, MIT). Sidecar FastAPI en [services/gflights-sidecar/main.py](services/gflights-sidecar/main.py) + `pyproject.toml` + README.
- ✅ `gflightsConfig()` agregado en [config.ts](src/lib/config.ts) (`GFLIGHTS_BASE_URL`, `GFLIGHTS_USE_MOCK`) + `.env.example`.

### Fase 1 — Nuevo proveedor de referencia "Google Flights (API interna)" — ✅ HECHA
- ✅ [gflights.ts](src/lib/flights/providers/gflights.ts) implementa `FlightProvider` (`bookable:false`), con mapper tolerante (`mapGflightsItems`) y mock ([gflightsMock.ts](src/lib/flights/providers/gflightsMock.ts)), espejo de itamx/apify.
- ✅ Registrado en [registry.ts](src/lib/flights/providers/registry.ts) como `gflights`.
- ✅ Tests del mapper ([gflights.test.ts](src/lib/flights/providers/gflights.test.ts), 4 casos). Suite completa: **69/69 verde**, typecheck limpio.
- ✅ **Apify queda como fallback** (no default en `FLIGHTS_PROVIDERS`).
- ✅ Resultado: segunda opinión de Google Flights **gratis y más rápida**, funcionando en mock **y validada contra Google Flights REAL**.
- ✅ **Validación real hecha** (sidecar `fli` 0.9.0 levantado y probado punta a punta):
  - `/search` one-way EZE→MIA → **$371 USD** real (American), IATA correcto, booking token.
  - `/search` round-trip EZE↔MIA → **$653 USD**, ida y vuelta separadas OK.
  - `/price-graph` (mes en 1 llamada) → 16 días en USD, más barato marcado.
  - Cadena completa `gflights.ts → sidecar → Google Flights` → 81 itinerarios reales, `bookable=false`, markup 0.
  - **Hallazgo clave:** hay que pasarle `currency` + `country` (POS) a `fli`; sin eso infiere la región por IP y devuelve **otra moneda** (nos daba ARS etiquetado como USD). Ya corregido en el sidecar: `market` del dominio → `country` de fli. **Refuerza el caso D del plan (POS/moneda).**
  - Fixes aplicados al mapper del sidecar: IATA vía `.name`, precio en la moneda pedida, tuplas de round-trip, `self_transfer`/`booking_token`, enum `MaxStops` real.

### Fase 2 — Calendario/fecha-más-barata barato + buscador de links
- **Calendario — ✅ HECHO y validado contra Google Flights real.**
  - Nuevo [gflightsCalendar.ts](src/lib/flights/providers/gflightsCalendar.ts): trae el rango completo en **1 sola llamada** al `/price-graph` del sidecar (one-way y round-trip vía `stayDays`→`duration` de fli).
  - [calendar/route.ts](src/app/api/flights/calendar/route.ts) ahora prioriza fuentes: **1) gflights (1 llamada, gratis) → 2) itamx (loop lento) → 3) Ignav (loop pago, fallback)**. Cada una cae a la siguiente si no trae precios.
  - Test de mock permanente ([gflightsCalendar.test.ts](src/lib/flights/providers/gflightsCalendar.test.ts)). Suite: **71/71 verde**, typecheck limpio.
  - **Medición real:** calendario de 15 días EZE→MIA en **161 ms con 1 llamada**, 15/15 días con precio, más barato marcado. Antes: 15 requests **pagos** a Ignav + segundos. Ahí está el ahorro de costo y latencia.
  - El modo "todo-Ignav" (preciso) sigue disponible como fallback automático.
- **Links de reserva — ✅ HECHO (con hallazgo GRANDE tras revisión a fondo).**
  - Primera prueba de `get_booking_options` en **one-way** → Google devuelve `ErrorResponse` (anti-bot). Parecía muro total.
  - **Revisión a fondo: el muro es SOLO de one-way. En ROUND-TRIP `get_booking_options` SÍ funciona** y devuelve **links de OTA/aerolínea REALES con URL directa** (probado: Ovago, Alaska, Booking.com, Gotogate, Mytrip, OneTravel, Flightnetwork...). Y confirma el caso B del plan: la OTA suele ser **más barata** que el precio mostrado (ej. Ovago $347 vs $355).
  - **Implementado end-to-end:**
    - Sidecar `POST /booking-links`: re-ejecuta la búsqueda (el `booking_token` es **estable** entre búsquedas), matchea el itinerario y llama `get_booking_options`. Devuelve vendedores con URL, precio y tipo (airline/ota).
    - `gflights.getBookingLinks(ref, ctx)` en [gflights.ts](src/lib/flights/providers/gflights.ts); [booking-link route](src/app/api/flights/booking-link/route.ts) pasa el contexto de búsqueda; [page.tsx](src/app/page.tsx) lo reconstruye desde el itinerario + la última búsqueda; [FlightResults.tsx](src/components/FlightResults.tsx) carga y muestra los links al expandir un itinerario de referencia.
    - **One-way:** Google no da links → cae al **deep link** a Google Flights (`buildGoogleFlightsUrl`, formato `?q=`) como fallback.
  - Validado end-to-end contra el server real: round-trip JFK↔LAX → **9 links de reserva directos**. Suite: **75/75 verde**.
- **Velocidad — ✅ revisada y ajustada.**
  - Medición real: **one-way ~1s** (0.46s cacheado), **price-graph 30d 0.13s** — ya rápido. **Round-trip** 4.8s en frío → se capó `top_n=3` en el sidecar (el más barato es idéntico con top_n 1..5; queda <1s caliente).
  - Se corrigió el banner de la UI que decía "~1 min" (era de itamx; gflights es rápido).
- ✅ Resultado: **menos requests pagos**, **heatmap rápido**, **links de reserva directos (OTA) en round-trip** + deep link en one-way, y **búsqueda veloz**. La emisión sigue por Ignav.

### Fase 3 — Resiliencia + observabilidad (patrones de trvl) — ✅ HECHA
- ✅ **Status tipado por proveedor** en [metrics.ts](src/lib/flights/metrics.ts): `ok / empty / timeout / rate_limited / error / skipped` — en vez de descartar en silencio.
- ✅ **Timeout por proveedor** en [aggregate.ts](src/lib/flights/aggregate.ts) (30s reservable / 90s referencia): uno colgado no bloquea a los demás.
- ✅ **Circuit-breaker**: tras 3 fallos seguidos se abre el circuito 60s y el proveedor se saltea (se registra `skipped`); un éxito lo resetea.
- ✅ **Métricas en vivo**: latencia media, tasa de éxito, último status/error, semáforo (`green/yellow/red/unknown`). Store en `globalThis` (compartido entre route handlers de Next).
- ✅ **Endpoint de salud** [GET /api/flights/providers](src/app/api/flights/providers/route.ts): metadata + métricas por proveedor → **feed del panel de Fase 4**.
- ✅ Tests ([metrics.test.ts](src/lib/flights/metrics.test.ts)); suite **81/81 verde**. Validado en vivo: Ignav 🟢 795ms, Google Flights 🟢 325ms, ambos 100% éxito.
- ⏭️ Opcional futuro: "primeros resultados" (`Promise.race`) para no esperar a ITA Matrix; persistir métricas.

### Fase 4 — Apartado visual de configuración — ✅ HECHA
- ✅ Página [/configuracion](src/app/configuracion/page.tsx) (link desde el ⚙ del header):
  - **Cards de proveedores** con **semáforo en vivo** (verde/amarillo/rojo/gris), latencia media, % éxito, llamadas, último error; badges Reservable/Referencia y "Links de reserva"; **toggle on/off** (Ignav siempre activo) y botón **"▶ probar (EZE→MIA)"** (smoke test).
  - **Márgenes y punto de venta**: markup vuelos/hoteles, mercado/POS, moneda, sales city de ITA, cache TTL — editables y persistidos.
- ✅ Persistencia: [settings.ts](src/lib/settings.ts) guarda un override en `.runtime-settings.json` (gitignoreado); [config.ts](src/lib/config.ts) lo lee **antes** del `.env` (override → env → default). Cambios **al instante**, sin reiniciar.
- ✅ Endpoints: [GET/PUT /api/settings](src/app/api/settings/route.ts) y [POST /api/flights/providers/test](src/app/api/flights/providers/test/route.ts).
- ✅ Tests ([settings.test.ts](src/lib/settings.test.ts)); suite **85/85 verde**. Validado en vivo: GET/PUT settings OK, smoke test gflights 104 resultados en 487ms, panel renderiza con métricas reales.
- ✅ Resultado: la agencia gestiona proveedores/markup/POS **sin tocar env**.

---

## Estado final del roadmap

**Fases 0–4 completas y validadas contra APIs reales.** El Cotizador pasó de "solo Ignav" a un motor multi-proveedor con: Google Flights gratis y rápido como referencia, calendario barato (1 llamada), **links de reserva directos de OTA** (round-trip), resiliencia con circuit-breaker/semáforo, y un **panel visual** para operarlo. Emisión sigue por Ignav; LiteAPI queda para cuando esté el alta.

### Fase 5 (opcional) — Fallback reservable Duffel
- Evaluar Duffel como segunda fuente **reservable** (búsqueda barata + links NDC) para cobertura donde Ignav no llega. Solo si el negocio lo pide.

---

## 7. Riesgos y mitigaciones

| Riesgo | Mitigación |
|--------|------------|
| Google rompe el protocolo interno (fli/gflights) | Sidecar aislado + **Apify como fallback** + mock; el resto de la app no depende de esa fuente (es referencia). |
| Anti-bot / bloqueo de IP | gflights-rs trae **proxy + rotación UA + rate-limit**; correr el sidecar con proxy; cachear price-graph. |
| ToS de Google (uso comercial de datos) | Es **precio de referencia interno**, no se revende como feed; la **reserva/emisión sigue por Ignav (autorizado)**. Documentar el uso. |
| Licencia de trvl (comercial €500/mes) | **No** integrarla; solo replicar patrones (permitido). |
| Sidecar Rust suma complejidad | Arrancar con **fli (Python)**, mismo patrón que itamx; migrar a Rust solo si hace falta por links/anti-bot. |
| Cierres de APIs (Amadeus/Kiwi 2026) | No construir sobre ellas; mantener Ignav + Duffel como ejes reservables. |

---

## 8. Recomendación en una línea

Enchufar un **sidecar propio de Google Flights (API interna, empezando por `fli`)** como proveedor de **referencia gratis y rápido**, usarlo para **abaratar el calendario** y **resolver links de reserva** (evaluando `gflights-rs` para eso), dejar **Apify como fallback**, robar de **trvl** los patrones de resiliencia, y coronar con un **panel visual** para gestionar proveedores/markup/POS sin tocar `.env`. Ignav sigue siendo el eje reservable; **Duffel** queda anotado como plan B reservable. **LiteAPI no entra hasta tener el alta.**

---

## Nota final — A desarrollar a futuro: "el vuelo más barato con requerimientos específicos" (enfoque IA)

El caso más difícil —y el que justifica todo lo anterior— es cuando el pedido **no** es "la fecha más barata" a secas, sino **"el vuelo más barato que cumpla estos requisitos"**: ej. *"lo más barato a Madrid en la primera quincena de octubre, que salga después de las 18 h, máximo 1 escala, en Star Alliance, sin self-transfer, volviendo un fin de semana, para 2 adultos + 1 infante"*.

Esto **no se resuelve con una búsqueda**; se resuelve **razonando sobre muchas búsquedas baratas y eligiendo**. Es exactamente el bucle de un agente de IA, y la arquitectura de este plan lo deja servido:

- **Cada proveedor ya es una "herramienta"** con un contrato uniforme (`FlightProvider.search()` / `getBookingLinks()`), y el flag `bookable` le dice a la IA qué sirve para *mirar* y qué para *vender*.
- **La exploración gratis (Google Flights) es la que habilita el razonamiento**: una IA puede barrer 100 combinaciones (fechas × aeropuertos × restricciones) sin miedo al costo, filtrar por los requisitos duros, armar un **top-K de candidatos**, y **recién ahí gastar** confirmando los mejores con Ignav/links.
- **La reconciliación (5.bis) es el control de calidad del agente**: si las fuentes no coinciden, la IA lo marca para revisión humana en vez de afirmar un precio falso.

Piezas a diseñar cuando se ataque esto (fuera del alcance actual):

1. **Modelo de "requisitos"** estructurado (duros vs. blandos): filtros obligatorios (escalas, alianza, horario, self-transfer) vs. preferencias ponderadas (más barato > menos escalas > mejor horario).
2. **Capa de herramientas/tools para la IA** (function-calling o MCP) que exponga: `explorar_mes`, `explorar_profundo (ITA)`, `confirmar_fechas (top-K)`, `resolver_links`. Los repos analizados (fli, gflights-rs, trvl) **ya vienen con servidor MCP** — es la puerta natural para enchufar la IA.
3. **Función de scoring/decisión**: cómo la IA rankea "barato *y* adecuado" (no sólo el mínimo), y cómo explica su elección al vendedor (trazabilidad).
4. **Presupuesto de costo por consulta**: tope de requests pagos que la IA puede gastar por pedido, para que "razonar" no se dispare en costo.

> En una línea: este plan optimiza *hoy* precio y latencia, pero además deja el terreno listo para que *mañana* una IA **razone, busque y elija** el vuelo más barato bajo requisitos específicos, usando los proveedores como herramientas y la exploración gratis como su campo de juego.

---

## Fuentes (research, agosto 2026)

- [10 Best Flight APIs in 2026: Free Tiers and Real Pricing — Thunderbit](https://thunderbit.com/blog/best-flight-api-with-free-tiers)
- [Top 5 Flight APIs in 2026 — ScrapingBee](https://www.scrapingbee.com/blog/top-flights-apis-for-travel-apps/)
- [Tequila by Kiwi vs Duffel — Duffel](https://duffel.com/why-duffel/tequila-by-kiwi-vs-duffel)
- [Duffel — pricing / plataforma](https://duffel.com/)
- [Flight Price Scraper 2026 — Apify](https://apify.com/makework36/flight-price-scraper)
- [5 Flight Search APIs — Travelpayouts](https://www.travelpayouts.com/blog/flight-apis-and-travel-project-ideas/)
- Repos analizados: [MikkoParkkola/trvl](https://github.com/MikkoParkkola/trvl) · [punitarani/fli](https://github.com/punitarani/fli) · [nas-/google-flights-rs](https://github.com/nas-/google-flights-rs)
