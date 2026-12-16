# Análisis Estático Pasivo del Front-End Público de OLA Mayorista (`www.ola.com.ar`)

**Fecha:** 2026-12-15  
**Alcance:** Análisis pasivo y estático exclusivamente de la home pública (`https://www.ola.com.ar/`), la página pública de login/portal de agencias (`https://www.ola.com.ar/agencia`) y los bundles `.js` referenciados por ambas páginas. Sin login, sin envío de formularios, sin fuzzing y sin invocar endpoints de API.  
**Directorio de trabajo aislado:** `C:\Users\octav\AppData\Local\Temp\ola-rea\target\` (fuera del repositorio).

> **Convención de evidencia:** Cada hallazgo se clasifica explícitamente como **OBSERVADO** (visto textualmente en archivo/header descargado), **INFERIDO** (deducción técnica directa sobre evidencia observada) o **DESCONOCIDO** (no determinable sin sesión autenticada o tráfico real).

---

## 1. Verificación de `robots.txt` y Política de Descarga

- **OBSERVADO:** Se consultó primero `https://www.ola.com.ar/robots.txt` (`curl.exe -sSL -A "<Chrome UA>"`). El servidor respondió **HTTP `404 Not Found`** devolviendo la página HTML de error estándar del sitio (no existe un archivo `robots.txt` con reglas `Disallow`).
- **OBSERVADO:** Total de requests ejecutadas: **9** (1 `robots.txt`, 1 `/`, 6 archivos `.js` referenciados, 1 `/agencia`), con pausa de 1 segundo entre requests y User-Agent genérico de navegador.

---

## 2. Lista de Archivos Analizados

Todos los archivos fueron descargados el 2026-12-15 desde `https://www.ola.com.ar` hacia `C:\Users\octav\AppData\Local\Temp\ola-rea\target\`.

| Archivo local (relativo a `target\`) | URL de origen | Bytes | Líneas | SHA-256 |
|---|---|---:|---:|---|
| `index.html` | `https://www.ola.com.ar/` | 321,116 | 2,836 | `e3f9cdc999faa2586cb966c1e519092fdbfb40ddc7fa5e876e7db12926e96e21` |
| `agencia.html` | `https://www.ola.com.ar/agencia` | 49,511 | 619 | `1d99ec3032d84794529b2376e4b53ecb52d0f19d2b9218db791602adfb4e568d` |
| `assets\jbx.js` | `https://www.ola.com.ar/assets/jbx.js?v20240305161652` | 300,643 | 10,089 | `c38ae8513ea9daf09a49ed7c57c3a9fb1f8d1c44981542eb9f032cd37fec81b6` |
| `assets\app\Ola\Web\WebPage.js` | `https://www.ola.com.ar/assets/app/Ola/Web/WebPage.js?v20261130165547` | 70,303 | 2,253 | `76810e02138786e008dc8f265148e2e1b3d9e11ff86c44de5fb0efd36a2354df` |
| `assets\app\Ola\Web\WebFront.js` | `https://www.ola.com.ar/assets/app/Ola/Web/WebFront.js?v20260106162730` | 19,058 | 577 | `5258174b19f4107556365c551cbf93269bc4ebf1a331ad60f7afdbb49179940a` |
| `assets\app\Ola\Web\WebFrontBuscador.js` | `https://www.ola.com.ar/assets/app/Ola/Web/WebFrontBuscador.js?20261019175600` | 41,419 | 1,280 | `0b6ffa215eb6b02c73c6571133c00c94c8c1a16eba8543d5a574582ec9b2dfe5` |
| `assets\app\Ola\Web\WebFrontCalculator.js` | `https://www.ola.com.ar/assets/app/Ola/Web/WebFrontCalculator.js?20250520121229` | 11,267 | 288 | `886e2caa88af78920d90f43b7f4e93a3172677a866ee6cc31c9841c474dd9033` |
| `assets\pub\inicio.js` | `https://www.ola.com.ar/assets/pub/inicio.js?v20260903174255` | 9,274 | 267 | `4b5b5a4e28e5864b3ec6ed5050dd99f5287f898bf5045b83869eb5c58bb524cb` |

*(Nota: los archivos JS se sirven **sin minificar ni ofuscar**, con nombres de clases, métodos y comentarios originales legibles).*

---

## 3. Ejecución de REA (`rea-agents`) y Resultado

Desde `C:\Users\octav\AppData\Local\Temp\ola-rea\` (vía `cmd /c` ya que `npx.ps1` está restringido por ExecutionPolicy de PowerShell):

```bat
npx -y rea-agents@latest analyze-javascript-application C:\Users\octav\AppData\Local\Temp\ola-rea\target --detail complete --json > app-evidence.json
```

- **Resultado:** Falló con **exit code `1`** y `app-evidence.json` vacío (`0 bytes`).
- **Error exacto observado (`rea-stderr.txt`):**
  ```text
  npm warn EBADENGINE Unsupported engine {
    package: 'rea-agents@7.1.0',
    required: { node: '^22.23.4 || ^24.22.1 || >=26.12.1' },
    current: { node: 'v24.18.0', npm: '11.16.0' }
  }
  REA requires Node.js 22.x (>=22.23.4), 24.x (>=24.22.1), 26.12.1+; this process runs Node.js 24.18.0. Install a supported release, then retry.
  ```
- **Continuación:** Siguiendo las instrucciones, se realizó **análisis estático manual completo** leyendo y buscando patrones sobre los 8 archivos descargados (facilitado por tratarse de código fuente JS sin minificar). Todas las citas refieren archivo + número de línea exacto.

---

## 4. Portal de Agencias (B2B) y Flujo de Búsqueda (Hoteles, Aéreos y Otros)

### 4.1 URL del portal B2B
- **OBSERVADO:** El portal B2B de OLA opera en el mismo dominio **`https://www.ola.com.ar/`**. Tanto la cabecera de `index.html:L280,L287` como el footer de `agencia.html:L421` indican *"Sitio exclusivo para agencias de viajes"* / *"uso exclusivo para profesionales del turismo"*.
- **OBSERVADO:** El acceso autenticado se inicia desde:
  - El modal flotante **"Ingreso Agencias"** presente en la home pública `https://www.ola.com.ar/` (`index.html:L120-161`, disparado por `app.openFloatingLoginForm()` en `index.html:L305`), o
  - La ruta pública dedicada **`https://www.ola.com.ar/agencia`** (`agencia.html:L51,L329-370`), que renderiza `<body class="app-web-webfront app-html-login web-private">` y el mismo formulario embebido (`class="app-form-login app-form-login-embed"`, título *"Contenido privado"*).
- **OBSERVADO:** Existen al menos dos integraciones externas/subportales lanzadas desde el portal tras autenticarse:
  - **NDC Aéreos:** `https://ndc.ola.com.ar/Account/LoginByCompany` (`WebFrontBuscador.js:L257`), mediante `POST` en pestaña nueva con `UserName` (email de la agencia) y `CompanyKey` (`f66852d3-f0a2-4dd4-9faf-0ab90999bbe4`).
  - **Cruceros (Krooze):** URL dinámica `json.urlKrooze + '?token=' + json.token` obtenida vía `xhr:action=krooze-login` (`inicio.js:L216-265`).

### 4.2 Transporte HTTP y Envoltorio Común (`app.xhrRequest`)
- **OBSERVADO (`jbx.js:L6040-6175`, `WebPage.js:L1339-1371`):**
  - El frontend NO usa `fetch()`, Axios ni GraphQL; usa **`XMLHttpRequest`** envuelto en `JBX.com.Http`.
  - **Método:** `app.xhrRequest` fuerza **`POST`** en todas las llamadas (`WebPage.js:L1344`: `opts.method = 'POST'`).
  - **Content-Type:** `application/x-www-form-urlencoded` (`jbx.js:L6094`), salvo que se adjunten archivos (`FormData`).
  - **Campos inyectados en el body de TODA llamada `app.xhrRequest` (`WebPage.js:L1363-1368`):**
    - `ws:id`: `app.SocketId` (ID de sesión de Socket.IO en `wss://websocket.ola.com.ar`).
    - `xhr:id`: nombre interno de la instancia `JBX.com.Http` (ej. `Http1`).
    - `xhr:request`: `'1'`.
    - `xhr:target`: opcional, nombre de panel(es) separados por `::` (ej. `ola-panel-buscador::ola-panel-contenido`).
    - `xhr:referer`: `document.location` codificado.
    - Además, cuando lo envían formularios (`app.xhrGetForm`, `WebPage.js:L1307-1338`) se concatenan los campos del `<form>`, y en llamadas automáticas se añade `xhr:auto=1`.

### 4.3 Llamadas para Búsqueda de Hoteles y Aéreos

#### A. Autocomplete de orígenes y destinos (`inc-search`)
- **OBSERVADO (`WebPage.js:L310-502`, `WebFrontBuscador.js:L139-140`, `index.html:L387`):**
  - **Host / Ruta:** `https://www.ola.com.ar/buscar/aereos` (aéreos) o `https://www.ola.com.ar/buscar/paquetes` (paquetes) u otra ruta configurada en `app.setIncrementalSearch(..., url)`. **INFERIDO** para hoteles: `/buscar/hoteles` cuando se selecciona la solapa Hoteles.
  - **Método:** `POST` (`app.xhrRequest`).
  - **Body (`application/x-www-form-urlencoded`):**
    `ws:id=<sid>&xhr:id=<id>&xhr:request=1&xhr:auto=1&xhr:action=inc-search&name=<data-inc-search-name>&q=<texto>&xhr:referer=<url>`
    - `name` observado en HTML/JS: `des-aereo` (`WebFrontBuscador.js:L129,L134`), `des-paquetes` (`index.html:L383`). Para hoteles es **DESCONOCIDO** el valor exacto de `data-inc-search-name` hasta cargar el HTML parcial de `/svs/hoteles`.
  - **Respuesta OBSERVADA (`WebPage.js:L454-488`):** JSON puro con `status: "OK"` y una de dos estructuras:
    - `{ items: [{ Code: string, Text?: string, Label: string }] }`, o
    - `{ groups: [{ Name: string, Items: [{ Code: string, Text?: string, Label: string }] }] }`.
    - En caso vacío: `{ error?: string }`.

#### B. Búsqueda de Hoteles
- **OBSERVADO (`WebFrontBuscador.js:L67-74, L360-395`, `index.html:L2167,L2183`):**
  - **Host / Ruta:** `https://www.ola.com.ar/buscar/hoteles?<query>`
  - **Método:** `POST` (disparado por `app.front.buscador.getBuscador(frm, 'hoteles', p)` -> `app.xhrRequest({ url: '/buscar/hoteles?' + q.join('&'), indicators: [...] })`). *(Nota: las tarjetas destacadas de `index.html:L2167,L2183` también enlazan vía `GET` directo a esas mismas URLs de `/buscar/hoteles?...`).*
  - **Query params observados:**
    - `des`: código/ID del destino u hotel (`des[code]`). En `index.html:L2167,L2183` se observan IDs numéricos (`46164`, `45312`).
    - `dte`: fechas check-in y check-out unidas por `.` (`YYYY-MM-DD.YYYY-MM-DD`, ej. `2027-03-01.2027-03-07`).
    - `pax`: habitaciones separadas por `-`, y dentro de cada habitación adultos + edades de menores separadas por `.` (`<adl1>.<age1>.<age2>-<adl2>...`, ej. `2` o `2.5.8-1`).
    - `nme`: filtro opcional por nombre de hotel.
    - `sf` / `st`: si `nme` no está vacío, envía `sf=PRC` y `st=ASC` (`WebFrontBuscador.js:L390-393`).
  - **Body (`POST`):** `ws:id=<sid>&xhr:id=<id>&xhr:request=1&xhr:referer=<url>` (`WebPage.js:L1363-1368`).
  - **Forma de respuesta:** **INFERIDO** — Dado que `getBuscador` no pasa `callback` propio, usa `app.onXhrRequestCallback` (`WebPage.js:L1393-1420`) y `app.xhrParseJSON` (`WebPage.js:L1372-1388`), por lo que la respuesta del servidor sigue el formato híbrido JSON + bloques `<!-- { #TEMPLATE::... } -->` (ver Sección 7), posiblemente combinada con eventos push por WebSocket (`ws:id`) si la búsqueda de proveedores es asíncrona. **DESCONOCIDO** qué HTML/JSON específico retorna hasta capturar una búsqueda autenticada.

#### C. Búsqueda de Aéreos (GDS / Regular y NDC)
- **OBSERVADO — Buscador estándar (`WebFrontBuscador.js:L67-74, L172-211`):**
  - **Host / Ruta:** `https://www.ola.com.ar/buscar/aereos?<query>`
  - **Método:** `POST` (vía `app.front.buscador.getBuscador(frm, 'aereos', p)`).
  - **Query params observados:**
    - `tpo`: tipo de viaje (`OW` = solo ida, `MD` = multidestino; se omite si es `RT` ida y vuelta).
    - `des`: secuencia de códigos IATA de origen/destino unidos por `.` (ej. `BUE.MIA` o múltiples pares en `MD`).
    - `dte`: fechas `YYYY-MM-DD` unidas por `.` (ej. `2027-03-01.2027-03-10`).
    - `pax`: `<adl>.<chd>.<inf>` (ej. `2.1.0`).
    - `cab`: código de cabina; se omite si es `'ECO'`.
    - `usd`: `'1'` si está marcado el checkbox de tarifa en dólares (`WebFrontBuscador.js:L204-208`).
  - **Body (`POST`):** `ws:id=<sid>&xhr:id=<id>&xhr:request=1&xhr:referer=<url>`.
  - **Forma de respuesta:** **INFERIDO** igual que hoteles (formato `app.xhrParseJSON` con JSON + `#TEMPLATE::` y eventual progreso por WebSocket). **DESCONOCIDO** el esquema concreto de tarifas/itinerarios.
- **OBSERVADO — Acceso NDC (`WebFrontBuscador.js:L212-269`):**
  - Requiere login previo (`app.LoginStatus == 'LOGGED_IN'`).
  - Primero verifica habilitación consultando panel `popup-solicitud-ndc` (y si corresponde solicita alta con `xhr:action=ndc-solicitud`).
  - Cuando está activo (`showNDC(true, email)`), genera y envía un formulario HTML tradicional `POST` a **`https://ndc.ola.com.ar/Account/LoginByCompany`** en `_blank` con:
    - `UserName`: email de la agencia (`data.email` devuelto en login, `WebPage.js:L2192`).
    - `CompanyKey`: `'f66852d3-f0a2-4dd4-9faf-0ab90999bbe4'` (hardcodeado en `WebFrontBuscador.js:L252`).

---

## 5. Tabla de Orígenes, Hosts y Endpoints Candidatos

| Origen / Host | Ruta / Endpoint | Método / Protocolo | Estado | Propósito y Evidencia |
|---|---|---|---|---|
| `https://www.ola.com.ar` | `/` | `GET` (HTML SSR) | **OBSERVADO** | Home pública + modal de login (`index.html`). |
| `https://www.ola.com.ar` | `/agencia` | `GET` / `POST` XHR | **OBSERVADO** | Página pública de login B2B (`agencia.html:L51,L329`) y dashboard de agencia tras autenticar (`index.html:L315`). |
| `https://www.ola.com.ar` | `/` (o URL actual) con `xhr:action=user-login` | `POST` XHR | **OBSERVADO** | Login de agencias: `login:user`, `login:pass`, `login:2fa[]`, `login:options`, `login:loginTries`, `event:origin` (`index.html:L120-161`, `WebPage.js:L1670-1732`). |
| `https://www.ola.com.ar` | URL actual con `xhr:action=password-reset` | `POST` XHR | **OBSERVADO** | Cambio de contraseña expirada (`reset:current_user`, `reset:current_pass`, `reset:new_pass`, `reset:repeat_pass`) (`index.html:L162-196`). |
| `https://www.ola.com.ar` | URL actual con `xhr:action=code-check` / `code-verify` | `POST` XHR | **OBSERVADO** | Consulta estado 2FA, genera QR (`validate=0`), borra QR (`delete=1`) o valida código de 6 dígitos (`digit[]`, `validate=1`) (`WebFront.js:L459-568`, `index.html:L208-260`). |
| `https://www.ola.com.ar` | URL actual con `xhr:action=user-check` / `user-refresh` / `user-logout` / `user-signout` | `POST` XHR | **OBSERVADO** | Keep-alive de sesión, verificación periódica y cierre de sesión (`WebPage.js:L1733-1806`). |
| `https://www.ola.com.ar` | `/svs/<servicio>` (`aereos`, `hoteles`, `paquetes`, `grupales`, `circuitos`, `assist_card`, `cruceros`, `actividades`, `autos`, `traslados`, `disney`, `universal`, `enjoy`) | `POST` XHR (`xhr:target=ola-panel-buscador::ola-panel-contenido`) | **OBSERVADO** | Cambia la solapa del buscador y recarga formulario/contenido (`WebFrontBuscador.js:L17-23`, `index.html:L339-353`). |
| `https://www.ola.com.ar` | `/buscar/aereos` | `POST` XHR | **OBSERVADO** | Búsqueda de aéreos (`tpo`, `des`, `dte`, `pax`, `cab`, `usd`) y autocomplete (`xhr:action=inc-search`) (`WebFrontBuscador.js:L139,L172-211`). |
| `https://www.ola.com.ar` | `/buscar/hoteles` | `POST` XHR / `GET` | **OBSERVADO** | Búsqueda de hoteles (`des`, `dte`, `pax`, `nme`, `sf`, `st`) (`WebFrontBuscador.js:L360-395`, `index.html:L2167,L2183`). |
| `https://www.ola.com.ar` | `/buscar/paquetes`, `/buscar/grupales`, `/buscar/circuitos`, `/buscar/actividades`, `/buscar/traslados`, `/buscar/assistcard` | `POST` XHR / `GET` | **OBSERVADO** | Búsquedas de otros verticales (`WebFrontBuscador.js:L16,L67-74,L718-1231`). |
| `https://www.ola.com.ar` | `/buscar/autos` | `POST` XHR | **OBSERVADO** | Búsqueda de autos y selector de oficinas (`xhr:action=get-cars-stores&locationId=...` -> JSON `items[{Code,Group,Label}]`) (`WebFrontBuscador.js:L396-501,L615-650`). |
| `https://www.ola.com.ar` | `/carrito`, `/usuario/recuperar`, `/usuario/verificar`, `/usuario/alta`, `/agencia/perfil?convenio=1`, `/agencia/mapa` | `GET` / `POST` XHR | **OBSERVADO** | Carrito de reservas con TTL, recuperación/alta de usuario, acuerdo comercial y mapa de agencias (`index.html:L133-159,L271,L280,L307`). |
| `https://www.ola.com.ar` | URL actual con `xhr:action=hdr-message`, `get_bines`, `parques-solicitud`, `krooze-solicitud`, `krooze-login`, `ndc-solicitud` | `POST` XHR | **OBSERVADO** | Mensajes de header, promos cuotas AR, habilitación parques/Krooze/NDC (`WebFront.js:L101`, `WebFrontCalculator.js:L129`, `inicio.js:L165-251`, `WebFrontBuscador.js:L228`). |
| `wss://websocket.ola.com.ar` | `/socket.io/?uid=<UID>&EIO=4&transport=websocket` | `WSS` (Socket.IO / Engine.IO v4) | **OBSERVADO** | Canal bidireccional conectado al iniciar la página (`index.html:L117`, `WebPage.js:L1539-1640`). Recibe/emite eventos `user-status`, `login-close`, etc., y provee `app.SocketId` (`ws:id`) para asociar XHR con push del servidor. |
| `https://ndc.ola.com.ar` | `/Account/LoginByCompany` | `POST` form (`_blank`) | **OBSERVADO** | SSO hacia el portal de vuelos NDC de OLA (`WebFrontBuscador.js:L257`). |
| `http://admin.ola.com.ar` | `/files/ola_front/...` | `GET` | **OBSERVADO** | Alojamiento de imágenes/banners estáticos del CMS (`index.html:L332,L484,...`). |
| `https://cdn.agentbot.net` / `https://aivo-assets.s3.amazonaws.com` | `/core/latest/core.js`, `/core/<token>.js` | `GET` | **OBSERVADO** | Widget de chatbot Aivo ("OLI - En línea") con cambio de token al loguear (`WebFront.js:L26,L342-429`). |
| `https://i.k-analytix.com` | `/k.js` | `GET` | **OBSERVADO** | Script anti-fraude / fingerprinting de Konduto (`index.html:L97`, `agencia.html:L96`). |
| `https://www.googletagmanager.com`, `https://connect.facebook.net` | `/gtag/js?id=G-Y6ZZ9HQHQM`, `/en_US/fbevents.js` | `GET` | **OBSERVADO** | Analítica (GA4 y Meta Pixel) (`index.html:L5,L76`). |
| *Backend interno GDS / Bedbanks* | *Opaco al navegador* | *Server-to-server* | **DESCONOCIDO** | No hay llamadas directas del browser a APIs externas de inventario (Amadeus, Sabre, Hotelbeds, Juniper, etc.); todo se enruta vía backend de `www.ola.com.ar` (excepto SSO a `ndc.ola.com.ar` y Krooze). |

---

## 6. Stack Tecnológico, Proveedor de Motor y Autenticación

### 6.1 Stack del Front-End (OBSERVADO / INFERIDO)
- **OBSERVADO:** JavaScript vanilla (ES6+: arrow functions, `class`, `WeakMap`, `ResizeObserver`, `fetch` ausente) apoyado en una **librería UI/DOM propia llamada `JBX`** (`/assets/jbx.js`) y un namespace de aplicación **`app`** (`/assets/app/Ola/Web/WebPage.js`) con submódulos `app.front`, `app.front.buscador`, `app.front.calculator`, `pub.inicio`.
- **OBSERVADO:** Usa `eval()` para ejecutar scripts incluidos en fragmentos HTML cargados vía XHR (`WebPage.js:L135,L138`) y carga dinámica de CKEditor 5 (`/assets/ckeditor5/ckeditor.js`, `WebPage.js:L232`).
- **INFERIDO:** No utiliza React, Vue, Angular, Svelte ni Next.js. No hay `window.__CONFIG__` ni bundles empaquetados por Webpack/Vite.

### 6.2 Stack del Backend y Pistas de Proveedor Tecnológico
- **INFERIDO (fuerte evidencia):** Backend en **PHP propio desarrollado a medida por OLA**, evidenciado por:
  1. Eventos internos llamados `php-header-message` y `php-panel-change` (`WebFront.js:L29-35`).
  2. Nombre de cookie de sesión en formato array típico de PHP: `OlaFront[1][uid]` (`index.headers.txt`).
  3. Header de respuesta `expires: Wed, 11 Jan 1984 05:00:00 GMT` (`index.headers.txt`), valor literal clásico de `session_cache_limiter('nocache')` en PHP.
- **OBSERVADO (motores y terceros):**
  - **Sin rastros de enlatados externos en el front:** Búsqueda exhaustiva en los 8 archivos dio **0 coincidencias** para `juniper`, `travelcompositor`, `travelgate`, `hotelbeds`, `amadeus`, `sabre` y `kiu`.
  - **Nombre interno `olaclik`:** Se observó el evento `login-olaclik` asociado al botón de hoteles (`WebFrontBuscador.js:L683-689`), consistente con marca/módulo histórico propio de OLA.
  - **Cruceros vía Krooze:** Integración explícita mediante `xhr:action=krooze-login` -> `urlKrooze?token=...` (`inicio.js:L216-265`).
  - **Vuelos NDC en subdominio separado (`ndc.ola.com.ar`):** La ruta `/Account/LoginByCompany` (`WebFrontBuscador.js:L257`) sugiere una aplicación ASP.NET / .NET separada (propia o white-label con `CompanyKey` GUID); el motor NDC detrás de ese subdominio es **DESCONOCIDO** desde el front público.
  - **Socket.IO / Node (probablemente) en `wss://websocket.ola.com.ar`:** Servidor Engine.IO v4 (`EIO=4`, `WebPage.js:L1546`) para sincronización de estado de usuario y push asíncrono.

### 6.3 Mecanismo de Autenticación
- **OBSERVADO:**
  - **Credenciales:** `POST` `application/x-www-form-urlencoded` con `xhr:action=user-login`, `login:user`, `login:pass`, `login:2fa[]` (6 dígitos opcionales/condicionales), `login:options` (JSON) y `login:loginTries` (`index.html:L120-161`, `WebPage.js:L1670-1732`).
  - **Cookie de sesión:** `OlaFront[1][uid]=<UUID>; path=/; secure; HttpOnly` (`index.headers.txt`). Se asigna desde la primera visita y se reutiliza como `app.UID` en `app.Init(uid, status, wsurl)` (`index.html:L114-118`, `WebPage.js:L1655`).
  - **2FA (Segundo Factor):** TOTP de 6 dígitos vinculado con **Google Authenticator** (`index.html:L224`). Si el usuario no tiene 2FA activo, el servidor responde `inactive: true` al evento `code-check` y obliga a escanear QR (`code-verify`) y confirmar 6 dígitos (`WebFront.js:L459-568`). Si ya está activo y el servidor lo requiere, devuelve `second_factor: true` en el login para mostrar el input OTP (`WebPage.js:L1705-1709`).
  - **JWT / Bearer / CSRF:** **NO observados.** No se envía `Authorization: Bearer` ni `X-CSRF-Token` en `JBX.com.Http` (`jbx.js:L6040-6108`) ni en `app.xhrRequest` (`WebPage.js:L1339-1370`); se envía `xhr:referer` y `ws:id` en el body.
  - **Control de sesión activa:** Timers `app.login.refresh` (`user-refresh`), `app.login.expire` / `app.login.signout` (`user-check`) y eventos por WebSocket (`user-status`, `user-force-logout`) que cierran sesión o sincronizan estado entre pestañas (`WebPage.js:L1762-1893,L2064-2084`).

---

## 7. Renderizado (JSON vs HTML del Servidor) e Implicación para Automatización

- **OBSERVADO (`WebPage.js:L1372-1388, L1485-1533`):** El front **NO es una SPA** que consuma JSON de resultados para renderizar tarjetas en el navegador. Opera con un **protocolo mixto JSON + HTML pre-renderizado en el servidor (SSR parcial)**:
  1. `app.xhrParseJSON` espera una cabecera JSON (`{ status: "OK", title, url, event, data, js, css, scripts, attributes }`) seguida opcionalmente de múltiples bloques separados por `<!-- { #TEMPLATE::<ruta-panel> } -->`.
  2. Cada bloque `#TEMPLATE::...` contiene **HTML ya generado por el servidor PHP**, que el navegador inyecta directamente vía `el.innerHTML = html` en los nodos `[data-panel="..."]` (`WebPage.js:L108,L1519-1529`) y luego evalúa cualquier `<script>` contenido con `eval()` (`WebPage.js:L130-145`).
  3. Solo los controles auxiliares (autocomplete `inc-search`, selector de oficinas `get-cars-stores`, calculadora `get_bines`, SSO `krooze-login`) devuelven JSON puro.
- **INFERIDO (decisión para Chromium / scraping):**
  - Para **autocomplete** (`/buscar/...` con `xhr:action=inc-search`), la respuesta ya es **JSON puro** (`items`/`groups`), ideal para consultar o interceptar por red.
  - Para **resultados de búsqueda de hoteles y aéreos**, dado que el servidor entrega **HTML dentro de `<!-- { #TEMPLATE::... } -->`** (y potencialmente actualizaciones progresivas vía `wss://websocket.ola.com.ar`), en Chromium conviene:
    - **Interceptar la respuesta XHR** de `/buscar/hoteles` y `/buscar/aereos` (y los frames de Socket.IO) para detectar de forma determinística cuándo terminó la carga y qué paneles HTML/JSON se recibieron, **y parsear ese HTML** (o leer el DOM estabilizado tras inyectarse `#TEMPLATE::`), sin depender de una API JSON de tarifas que probablemente no exista en el front principal.
    - *(A confirmar con el HAR autenticado si las búsquedas de hoteles/aéreos inyectan algún `<script>` con JSON embebido dentro del HTML del panel o si todo viene en markup HTML).*

---

## 8. Señales Anti-Automatización Visibles

| Mecanismo | Estado | Evidencia exacta | Impacto para Chromium / scraping |
|---|---|---|---|
| **Cloudflare WAF/CDN** | **OBSERVADO** | Headers `Server: cloudflare`, `CF-RAY`, `cf-cache-status: DYNAMIC` (`index.headers.txt`); script `/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js` (`index.html:L2596`). | En requests GET públicas no mostró Turnstile ni JS Challenge, pero puede activar desafíos o rate limiting dinámico si detecta patrón headless/bot o ráfagas. |
| **Konduto (anti-fraude / fingerprinting)** | **OBSERVADO** | Carga `https://i.k-analytix.com/k.js` con `public_key: "5923082503"`, `post_on_load: false`, y define `sendKondutoEvent` + `Konduto.getVisitorID()` (`index.html:L88-111`, `agencia.html:L87-110`). | Recopila huella de navegador/dispositivo (`visitor_id`) típicamente usada en flujos de checkout/pago o riesgo de fraude. Conviene no bloquear `k-analytix.com` en Chromium si se opera autenticado. |
| **Bloqueo / contador de intentos de login** | **OBSERVADO** | `localStorage.getItem('loginTries')` con TTL de 30 min enviado en campo oculto `login:loginTries`; el servidor responde `data.loginAttemptsExceeded == 1` (*"su cuenta se encuentra bloqueada"*) (`WebPage.js:L1678-1690,L2116-2183`). | Nunca automatizar reintentos ciegos de login; un fallo repetido bloquea la cuenta de la agencia. |
| **2FA obligatorio (Google Authenticator)** | **OBSERVADO** | Formulario OTP de 6 dígitos y enrolamiento QR obligatorio si está inactivo (`index.html:L137-155,L208-260`, `WebFront.js:L459-568`). | Un login desatendido requiere guardar cookies/perfil persistente de Chromium (y/o contar con el secreto TOTP si la cuenta pide 2FA). |
| **Activity tracking & WebSocket binding** | **OBSERVADO** | Escucha `click`, `mousemove`, `keydown` (`WebPage.js:L1668,L2203-2211`) para disparar `user-check`; vincula cada XHR al `ws:id` de `wss://websocket.ola.com.ar`. | Si se replican llamadas HTTP fuera del browser, el servidor espera sesión activa y posiblemente `ws:id` conectado; en Chromium real el WS y eventos ocurren naturalmente. |
| **reCAPTCHA / hCaptcha / Turnstile** | **NO OBSERVADO** | Sin ocurrencias en HTML ni JS públicos descargados. | No hay CAPTCHA visible en el login o buscador público. |
| **Akamai / Imperva / DataDome / Tokens firmados por request** | **NO OBSERVADO** | Sin scripts de esos proveedores ni headers/campos con firma HMAC/nonce por request en `JBX.com.Http` / `app.xhrRequest`. | No se observó firma criptográfica por request en el cliente público. |

---

## 9. Protocolo de Captura HAR Autenticada (Para Siguiente Paso con REA)

El objetivo es capturar en un único `.har` el flujo real de un vendedor logueado realizando **1 búsqueda de hotel** y **1 búsqueda de aéreo**, para analizarlo luego con REA (`inspect_web_network_capture`) sin exponer credenciales ni datos de pasajeros.

### Paso 1: Preparación del navegador (Chrome)
1. Abrir una ventana nueva de **Google Chrome** (preferiblemente un perfil limpio o ventana de incógnito sin extensiones bloqueadoras de anuncios/trackers).
2. Abrir **DevTools** (`F12` o `Ctrl+Shift+I`) y entrar a la pestaña **Network**.
3. Marcar las casillas:
   - **`Preserve log`** (obligatorio, para no perder requests entre redirecciones o cambios de panel).
   - **`Disable cache`** (para ver también los `.js` específicos de hoteles/aéreos que se cargan tras el login).
4. En el filtro de tipos de Network, dejar seleccionado **`All`** (así captura HTML, XHR/Fetch, JS cargados dinámicamente y el handshake/mensajes de WebSocket).
5. *(Opcional recomendado si Chrome no exporta frames WS en el HAR o se quieren ver aparte)*: tener presente que durante la búsqueda habrá tráfico en `wss://websocket.ola.com.ar` visible filtrando por **`WS`** -> pestaña **`Messages`**.

### Paso 2: Login y Búsqueda de Hotel + Aéreo
1. Navegar a `https://www.ola.com.ar/agencia` (o `https://www.ola.com.ar/` y abrir *Ingreso Agencias*).
2. Iniciar sesión con el usuario de agencia (y código 2FA si lo solicita) y esperar 3–5 segundos a que cargue completamente el panel autenticado.
3. **Búsqueda 1 — Hotel:**
   - Seleccionar la pestaña **Hoteles**.
   - Escribir un destino de prueba (ej. `Cancún` o `Miami` — mínimo 3 caracteres) y elegir una opción del autocompletado.
   - Elegir fechas futuras genéricas (ej. 5 noches dentro de ~3 meses) y dejar **2 adultos** (sin datos nominales).
   - Hacer clic en **BUSCAR** y esperar a que terminen de cargar todos los resultados y desaparezcan los indicadores de carga (si aparece streaming progresivo, esperar ~10–15 s hasta que estabilice).
   - Opcional útil: hacer clic en **1 hotel** para ver si la consulta de habitaciones/tarifas dispara otro endpoint XHR.
4. **Búsqueda 2 — Aéreo:**
   - Volver al buscador y seleccionar la pestaña **Aéreos**.
   - Escribir origen (ej. `Buenos Aires`) y destino (ej. `Miami`) eligiendo opciones del autocompletado.
   - Elegir fechas futuras genéricas (ej. ida y vuelta dentro de ~3 meses) y **1 o 2 adultos**.
   - Hacer clic en **BUSCAR** y esperar a que termine de cargar todo el listado de vuelos/tarifas.
   - *(No iniciar reserva ni cargar nombres/DNI/pasaportes de pasajeros; si se abre NDC en pestaña nueva, solo capturar la navegación inicial de esa pestaña si es necesario).*

### Paso 3: Exportación y Cierre de Sesión
1. En DevTools > Network, hacer clic en el botón **Export HAR...** (ícono de flecha hacia abajo / clic derecho sobre cualquier fila > **`Save all as HAR with content`**) y guardarlo fuera del repo (ej. `ola-captura-cruda.har`).
2. **Cerrar sesión inmediatamente** en el portal de OLA antes de compartir/analizar, para invalidar la cookie `OlaFront[1][uid]` capturada.

### Paso 4: Datos Sensibles a Tachar (Sanitización antes de análisis)
Crear una copia del archivo (ej. `ola-captura-sanitizada.har`) y reemplazar con `[REDACTED]` cualquier aparición de:
1. **Cookies y sesión:**
   - Todos los headers HTTP `Cookie` y `Set-Cookie` (especialmente **`OlaFront[1][uid]`** y cookies de Cloudflare como `__cf_bm` o `cf_clearance`).
2. **Credenciales y 2FA:**
   - El campo `postData` / `params` de la request `xhr:action=user-login`: valores de `login:user`, `login:pass`, `login:2fa[]` (y cualquier `reset:*` si se hubiera usado).
3. **Tokens / claves de subportales:**
   - Si aparecieran en respuestas JSON: `token`, `urlKrooze` con `?token=...`, `CompanyKey`, `uid`, `sid` / `ws:id` (si la sesión siguiera activa), `email` del usuario.
4. **Datos identificatorios de la agencia y usuarios:**
   - Nombre de usuario, correo corporativo, razón social, CUIT, teléfono, saldo/cuenta corriente o condiciones comerciales si aparecen en el panel `/agencia`.
5. **Datos de pasajeros:**
   - En principio no debería haber ninguno si se buscó de forma genérica; verificar que no haya nombres, documentos ni tarjetas en ningún parámetro o HTML capturado.

---

## 10. Limitaciones del Análisis Actual

1. **Fallo de REA por versión de Node:** `rea-agents@7.1.0` exige Node `>=24.22.1` (o `22.23.4+` / `26.12.1+`) y el entorno tiene `v24.18.0`, por lo que `app-evidence.json` no pudo generarse automáticamente. Se compensó leyendo directamente los fuentes JS sin minificar.
2. **Sin visibilidad de scripts dinámicos post-login ni de resultados:** El método `app.onXhrRequestComplete` (`WebPage.js:L1485-1504`) carga dinámicamente `json.js` y `json.css` al navegar a cada panel (`/svs/hoteles`, `/svs/aereos`, `/buscar/hoteles`, `/buscar/aereos`). Esos archivos específicos de resultados y la estructura exacta del HTML/JSON devuelto tras autenticar son **DESCONOCIDOS** hasta contar con el HAR autenticado.
3. **Sin visibilidad de frames de WebSocket:** Se confirmó la conexión a `wss://websocket.ola.com.ar/socket.io/?uid=...&EIO=4`, pero los eventos reales emitidos durante una búsqueda de disponibilidad (posible streaming de tarifas aéreas/hoteleras) solo pueden observarse durante una captura en vivo autenticada.
