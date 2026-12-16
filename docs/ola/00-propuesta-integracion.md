# Propuesta: integrar OLA Mayorista al catálogo de aéreos y hoteles (sin API)

> Estado: **v5** (2026-12-16 — F0.5, F1, F2 y F3 implementados y verificados). Integra:
> `01-investigacion-publica.md` (fuentes públicas, worker Gemini 4 Hydrogen),
> `02-analisis-rea-frontend.md` (análisis estático del portal) y
> `03-catalogo-endpoints-ola.md` (**HAR real** con login + 1 búsqueda de hotel + 1 de aéreo).
> Decisiones del usuario: **no hay API por ahora**; **hay usuario de agencia**; **el
> servidor puede manejar el 2FA** (secreto TOTP en el sidecar); **markup propio fijo
> de +200 a 300 USD** (default 250 USD) sobre el neto de OLA.

## 0. Resumen ejecutivo

- **OLA no tiene API pública.** Tuvo un Web Service XML privado para OTAs grandes;
  queda como pedido comercial a mediano plazo (§7).
- **El HAR confirmó que el replay HTTP es viable:** el portal es PHP con POSTs
  form-urlencoded, **sin CSRF, sin captcha y sin JWT**; los resultados vienen
  **completos en la respuesta XHR** (el WebSocket solo informa progreso) y el login
  es un POST con 6 dígitos TOTP → **login 100 % automático con `pyotp`**.
- **Recomendación:** un **sidecar `ola-sidecar`** (Python, como `itamx` y
  `gflights`) que **loguea solo, mantiene la sesión y repite las requests del
  portal** (replay HTTP + Socket.IO), y **parsea el HTML de resultados** a
  `HotelRate` / `FlightResult`. **Chromium queda como plan B** solo si OLA
  (Cloudflare/Konduto) rechaza el replay.
- **Los precios son muy ricos:** por cada hotel OLA informa **neto agencia, venta
  sugerida, comisión, IVA, gasto de gestión y RG 5617**; en aéreos, **tarifa,
  comisión (ya descontada) e impuestos**. El cotizador puede mostrar la ganancia
  real sin adivinar.
- **Es lento:** hoteles **~32 s**, aéreos **~13 s** por búsqueda → la UI tiene que
  mostrar OLA **de forma progresiva** ("buscando en OLA…") y cachear fuerte.
- **Regla de oro:** el sidecar **solo busca, nunca reserva** (OLA cobra
  penalidades por segmentos improductivos en FlyOla/Amadeus).

## 1. Restricción y objetivo

- Sin API: la integración sale del **portal web de agencias** con el usuario de
  Travel One, o de material que OLA ya distribuye (tarifarios, bloqueos).
- **Objetivo:** tarifas de OLA **al lado de** Ignav/LiteAPI (aéreos) y LiteAPI
  (hoteles), con **precio vendible**, markup, procedencia y USD normalizado. La
  reserva se **confirma en el portal de OLA** (deep link prellenado).
- **Fuera de alcance:** reservar o emitir automáticamente en OLA.

## 2. Alternativas evaluadas (sin API)

| # | Alternativa | Veredicto tras el HAR |
|---|-------------|-----------------------|
| **A** | **Replay HTTP** de las requests del portal (con sesión propia + Socket.IO) | ✅ **Elegida.** Sin CSRF, captcha ni firma por request; resultados completos en la XHR. Rápida (lo que tarde OLA) y liviana. |
| **B** | **Chromium (Playwright)** buscando como un humano e interceptando las XHR | 🟡 **Plan B** si Cloudflare/Konduto bloquean A. Mismo parser; solo cambia el transporte. |
| C | Híbrido (Chromium para login, replay para buscar) | ⚪ Innecesario: el login también es replay (POST + TOTP). Queda como variante de B. |
| D | Scraping del DOM renderizado | ⚪ Absorbido: igual parseamos el **HTML que devuelve el servidor**, pero sin navegador. |
| **E** | **Extensión de Chrome "Enviar a cotización"** sobre la sesión del vendedor | 🟡 Complemento opcional (riesgo casi nulo, reutiliza el parser). Baja de prioridad: con TOTP en el servidor, A cubre el caso. |
| **F** | **Importar tarifarios / bloqueos / charters** (PDF, newsletter) | ✅ En paralelo para el producto de bloqueo, que no se busca "por fecha". |
| G | Importar HAR | ✅ Usado para el descubrimiento (F0). Sirve para regenerar fixtures si OLA cambia el HTML. |
| H | Agente de IA navegando | ❌ Descartado (costo y latencia). |
| — | **Deep links "Ver en OLA"** (`/buscar/hoteles?des=…&dte=…&pax=…`) | ✅ Barato y útil desde el día 1, y también como "reservar en OLA". |

## 3. Lo que mostró el HAR (detalle en `03-catalogo-endpoints-ola.md`)

| Tema | Hallazgo | Impacto |
|------|----------|---------|
| Transporte | `POST` form a la URL de la página, con `ws:id`, `xhr:id`, `xhr:request=1`, `xhr:target`/`xhr:action`. Respuesta = JSON + HTML tras `<!-- { #TEMPLATE::… } -->` | Cliente HTTP simple |
| Login | `xhr:action=user-login` → `second_factor:true` → mismo POST con 6 dígitos → `LOGGED_IN`, `refresh: 600` | `pyotp` + keep-alive `user-check` cada 10 min |
| WebSocket | Solo `search-progress-*` y eventos de sesión | El cliente abre Socket.IO para tener un `ws:id` válido (**a confirmar en vivo** si es obligatorio) |
| Destinos | `inc-search` → JSON `{Code, Text}`; Miami = 1038, TUC = 2835 | Tabla persistente IATA/ciudad → `Code` OLA |
| Hoteles | `/buscar/hoteles?des&dte=in.out&pax` → 50 hoteles por página (`pn`), **32 s** | Parser probado **50/50 OK** |
| Aéreos | `/buscar/aereos?des=o.d&dte=ida.vuelta&pax=a.c.i&usd=1` → 10 tarjetas + `lazy-flight-chunk` (token) → resto; **13 s** | Parser probado **15/15 OK** (atributos `data-*`) |
| Precio hotel | **VENTA = NETO × 1,163** (comisión 16,3 %), IVA, gasto de gestión, **RG 5617**, impuestos en destino, no reembolsable / bajo petición | Ganancia real y avisos correctos |
| Precio aéreo | `data-price` = **neto a pagar a OLA**; desglose tarifa / comisión 12 % / impuestos; penalidades de cambio | Markup sobre neto, como Ignav |
| Origen del hotel | HotelBeds, WebBeds, WelcomeBeds, GoGlobal, World2Meet, Iberostar… | **Duplicados con LiteAPI** → dedupe obligatorio |

## 4. Arquitectura en el cotizador

Reutiliza el patrón existente (sidecars `itamx`/`gflights`, registry de
proveedores, `withAnnotations`, `sidecarJson`).

```
 Next.js (server)                          services/ola-sidecar (Python, FastAPI, :8792)
 ────────────────                          ─────────────────────────────────────────────
 flights/providers/ola.ts ──POST──▶ /flights/search ─┐
 hotels/providers/ola.ts  ──POST──▶ /hotels/search  ─┼─▶ OlaClient (httpx + python-socketio)
                                    /destinations   ─┘     ├─ SessionManager: login user+pass+TOTP (pyotp),
                                    /health  /session      │   keep-alive user-check c/600 s, re-login single-flight
                                                           ├─ DestinationResolver: inc-search → Code (caché en disco)
                                                           ├─ parsers: hoteles (div.hotel) / aéreos (data-* + lazy chunks)
                                                           ├─ guard: lista blanca de xhr:action (nunca reserva)
                                                           └─ límites: 1 búsqueda a la vez, cache 30 min, IP de oficina
                                                         [plan B: mismo SessionManager/parsers sobre Playwright]
```

### 4.1 Sidecar `services/ola-sidecar`
- **Secretos** en el `.env` del sidecar (nunca en el repo ni en el front):
  `OLA_USER`, `OLA_PASS`, `OLA_TOTP_SECRET` (base32). Los logs **nunca** los imprimen.
- **Sesión:** cookies en memoria + respaldo cifrado en `dataDir`. Re-login con
  backoff si `user-check` ≠ `LOGGED_IN` o si una búsqueda devuelve la vista de login.
- **Lista blanca de acciones:** `user-login`, `user-check`, `inc-search`,
  `lazy-flight-chunk` y los dos `xhr:target` de resultados. Cualquier otra acción
  (carrito, reserva) está **bloqueada por código**.
- **Endpoints internos:** `POST /hotels/search`, `POST /flights/search`,
  `GET /destinations?q=`, `GET /health` (estado de sesión + última búsqueda OK).
- **Contrato limpio** hacia Next (como `itamx`): JSON ya normalizado; los mappers
  TS solo adaptan.

### 4.2 Aéreos: `src/lib/flights/providers/ola.ts`
- `FlightProvider` `id: "ola"`, `bookable: true`, precio = **neto OLA** →
  `applyFlightPricing` aplica nuestro markup (igual que Ignav).
- `capabilities`: `reservableSearch: true`, `bookingLinks: true` (deep link),
  `priceCalendar: false`, `nativeMatrix: false`, `costPerCallUsd: 0`. **Solo en
  búsquedas simples** (no en matriz/calendario: 13 s por consulta y cuidamos la cuenta).
- Opt-in con `FLIGHTS_PROVIDERS=...,ola`; procedencia, USD e histórico salen de
  `withAnnotations`.
- `provenance.conditions`: equipaje (carry-on/mochila/despacho), cambio y
  devolución desde `data-bf-cambios-cancelaciones-by-currency`.

### 4.3 Hoteles: refactor a capa de proveedores, después OLA
Hoy `liteApiClient` está conectado fijo en `api/hotels/route.ts` y
`api/quote/research/route.ts`.
1. `src/lib/hotels/providers/` con `HotelProvider { id, label, bookable, searchRates(params, ctx) }`;
   LiteAPI pasa a ser el primero, sin cambios de comportamiento.
2. `registry.ts` + `HOTELS_PROVIDERS` (default `liteapi`) + `aggregate.ts` con
   `Promise.allSettled` (si OLA tarda o falla, LiteAPI responde igual).
3. `HotelRate` suma `provider`, `provenance`, `taxes` (IVA, gasto, RG 5617, en
   destino), `refundable`, `onRequest`, `supplier` (HotelBeds…), `alsoOffered[]`.
4. **Dedupe** por nombre normalizado + dirección + estrellas (y coordenadas si
   aparecen). Se muestra la más barata y "también en OLA/LiteAPI a $X".
5. **UI progresiva:** LiteAPI aparece primero y OLA se suma cuando llega (~30 s),
   con el SSE que ya existe (`lib/sse.ts`).

### 4.4 Precio, moneda e impuestos
- **Base del markup = NETO AGENCIA** de OLA (hoteles: tabla izquierda; aéreos:
  `data-price`). Se muestra además la **venta sugerida por OLA** (×1,163 en hoteles)
  como referencia. **Decisión de negocio:** usar nuestro markup o el PVP de OLA.
- **Moneda:** pedir siempre **USD** (`usd=1` en aéreos; en hoteles el filtro `fc=USD`).
  Si aparece ARS: tasa del panel de OLA (Dólar BSP, publicado a diario) como
  referencia, con `asOf` y `fx-stale`.
- **RG 5617, IVA y gastos de gestión:** van al desglose y a
  `provenance.warnings`, para no comparar contra LiteAPI/Ignav sin aclararlo.
- **Vigencia:** `confidence: "estimated"`; antes de enviar la cotización se
  re-busca esa opción puntual.

### 4.5 Operación y seguridad
- **Ritmo humano:** 1 búsqueda a la vez, nada de barridos de fechas contra OLA y
  cache de 30 min (misma búsqueda = 0 requests).
- Correr el sidecar desde la **IP de la oficina** (OLA monitorea IP y navegador);
  usar un **User-Agent de Chrome real** y mantener los mismos headers que el portal.
- **Canario** diario: 1 búsqueda fija. Si el parser devuelve 0 resultados con
  HTTP 200, el provider se **apaga solo** y alerta (OLA cambió el HTML).
- **Tests:** parsers con fixtures recortadas del HAR (3 hoteles, 3 vuelos,
  **sin** `ws:id`, `token`, `uid`, email ni booking-code), contrato del sidecar y
  agregador de hoteles con fallas parciales.

## 5. Plan por fases

| Fase | Qué | Depende de | Resultado |
|------|-----|------------|-----------|
| **F0** ✅ | Análisis estático + investigación pública + **HAR** + parsers de prueba | — | `01`, `02`, `03` |
| **F0.5** ✅ | **Prueba en vivo controlada**: login con TOTP (2,8 s) → 1 hotel Miami (50 tarjetas, 34 s) → 1 aéreo BUE⇄MIA USD (30 tarjetas desde USD 800,24 neto, 25 s) | `services/ola-sidecar/.env` | **Go de A** (replay HTTP + Socket.IO vivo) |
| **F1** ✅ | Refactor de la capa de proveedores de hoteles (`providers/`, `aggregate.ts` con dedupe + `alsoOffered`) + **parsers OLA con fixtures** + deep links "Ver en OLA" | Nada | Hoteles multi-proveedor; parsers testeados |
| **F2** ✅ | `ola-sidecar` (`:8792`): SessionManager + DestinationResolver + **hoteles** + UI progresiva SSE (`/api/hotels?stream=true`) + `/api/ola/import` | F0.5 + F1 | Hoteles OLA reales en el cotizador |
| **F3** ✅ | **Aéreos OLA** (incluye `lazy-flight-chunk`) como provider `ola` con markup fijo USD | F2 | Aéreos OLA en búsqueda simple |
| **F4** | `ola-bloqueos`: charters y bloqueos desde PDF/newsletter | Ejemplos de material | Catálogo de salidas fijas |
| **F5** | Endurecimiento: canario, re-verificación antes de cotizar, métricas en el panel; **plan B Playwright** solo si F2/F3 lo piden | F2–F3 | Operación estable |
| *(opc.)* | Extensión de Chrome "Enviar a cotización" | Parsers F1 | Vía sin automatización |

## 6. Riesgos

| Riesgo | Impacto | Mitigación |
|--------|---------|------------|
| OLA detecta y **bloquea la cuenta** (monitoreo de IP/búsquedas; Cloudflare/Konduto) | Alto | Volumen bajo, IP de oficina, headers reales, cache; prueba controlada (F0.5); plan B Chromium; hablar con el ejecutivo (§7) |
| **Penalidades por segmentos improductivos** | Alto (económico) | **Lista blanca de acciones**: el sidecar no puede reservar ni tocar el carrito |
| Acuerdo Comercial post-login sin leer | Medio-alto | Leerlo antes de F2 (está en `/agencia/perfil?convenio=1`) |
| **Secreto TOTP en el servidor** = la cuenta pierde el 2FA real | Medio | Usuario dedicado solo para la integración, `.env` fuera del repo, permisos mínimos, rotación si se filtra |
| OLA cambia el HTML | Medio | Selectores por `data-*` y clases estables, fixtures, canario, apagado automático |
| Lentitud (32 s / 13 s) | Medio | UI progresiva, cache, OLA nunca bloquea al resto de proveedores |
| Duplicados con LiteAPI (mismos bedbanks) | Medio | Dedupe + "también en…" |
| **El HAR tiene usuario y contraseña en texto plano** | Alto | **Borrarlo** de Descargas; cambiar la contraseña si se compartió |

## 7. Camino comercial en paralelo

OLA ya tuvo un **Web Service XML**. Conviene preguntarle al ejecutivo de cuenta
(cuestionario en `01-...`): si sigue activo y con qué requisitos; si aceptan un
**usuario técnico de solo disponibilidad** con IP fija; y si mandan **tarifarios de
bloqueos en Excel**. Si un día dan el XML, **solo cambia el transporte del
sidecar**: parsers TS, registry, UI y cotización quedan igual.

## 8. Lo que necesito de vos

1. **Secreto TOTP del usuario de integración** (base32, el texto del QR). La forma
   más simple: en "Restablecer QR", escanear el QR **con el celular y guardar el
   texto** (`otpauth://…secret=XXXX`) para el `.env` del sidecar. Ojo: restablecerlo
   invalida el QR anterior.
2. Para **F0.5**: cargar `OLA_USER`, `OLA_PASS` y `OLA_TOTP_SECRET` en
   `services/ola-sidecar/.env` (lo dejo armado y en `.gitignore`); yo corro
   **una** prueba controlada.
3. **Negocio:** ¿markup propio sobre el neto de OLA o usar la venta sugerida de OLA
   (+16,3 % en hoteles)?
4. ¿Arranco con **F1** (proveedores de hoteles + parsers con fixtures del HAR)?
5. ¿Tienen ejemplos de **tarifarios, bloqueos o newsletters** de OLA para F4?
