# Catálogo de endpoints del portal de OLA (desde el HAR real)

> Fuente: `www.ola.com.ar.har` (exportado por el usuario el 2026-12-16; 256 MB).
> Contiene 1 login con 2FA, 1 búsqueda de hotel (Miami, 15→22/01/2027, 2 adultos)
> y 1 búsqueda de aéreo (TUC⇄PUJ, 20→27/01/2027, 1 adulto, emitir en USD).
> Analizado **localmente** con scripts propios (REA no corre: pide Node ≥ 24.22.1).
> No se imprimieron ni copiaron credenciales, cookies ni tokens.
> Convención: **OBS** = observado en el HAR · **INF** = inferido · **?** = desconocido.

## 1. Transporte común

- Todas las llamadas son `POST` **form-urlencoded** a la **misma URL de la página**
  (`/`, `/svs/hoteles`, `/buscar/hoteles?…`, `/buscar/aereos?…`). **OBS**
- Campos fijos en cada request: `ws:id` (sid de Socket.IO), `xhr:id` (`Http<N>`),
  `xhr:request=1`, `xhr:referer` (URL actual); opcionales `xhr:target` (panel a
  renderizar), `xhr:action` (acción), `xhr:auto=1`. **OBS**
- La respuesta es `{"status":"OK", …}` y, si hay `xhr:target`, sigue un fragmento
  HTML después de `<!-- { #TEMPLATE::<target> } -->`. **OBS**
- **No hay CSRF ni JWT.** La sesión va en cookie (el HAR exportado no trae cookies:
  Chrome las quita). **OBS + INF**
- Socket.IO (`wss://websocket.ola.com.ar/socket.io/?uid=<uid>&EIO=4`) solo emite
  **progreso** (`search-progress-hotels*`, `search-progress-flight`) y eventos de
  sesión. **Los resultados vienen completos en la respuesta XHR, no por WS.** **OBS**
  **?** si el servidor valida que `ws:id` corresponda a un socket vivo.

## 2. Login

| Paso | Request | Respuesta |
|------|---------|-----------|
| 1 | `POST /` `xhr:action=user-login`, `login:user`, `login:pass`, `login:2fa[]`×6 vacíos, `login:options` | `data.second_factor: true` → pide el código |
| 2 | Igual, con los 6 dígitos TOTP en `login:2fa[]` | `status LOGGED_IN`, `refresh: 600`, `expire`, `activity` |
| 3 | `xhr:action=code-check`, `hdr-message` | `{"status":"OK"}` |

- **No hay captcha.** El login es un POST plano: con el **secreto TOTP en el
  servidor** se puede hacer 100 % automático (`pyotp`). **OBS + INF**
- Keep-alive: `xhr:action=user-check` (`xhr:auto=1`, `event:origin`) cada
  `refresh` = 600 s; devuelve `LOGGED_IN` + nuevo `expire`. **OBS**
- Autocomplete y portada responden **sin sesión** (`user-check → status NONE`). **OBS**

## 3. Autocomplete de destinos

`POST /buscar/hoteles` o `/buscar/aereos` con `xhr:action=inc-search`,
`name=des-hoteles | des-aereo`, `q=<texto>` →

```json
{"status":"OK","groups":[{"Name":"Ciudades","Items":[{"Code":1038,"Text":"Miami • Estados Unidos, Florida","countryCode":[55], "Label":"<html>"}]}]}
```

- Hoteles: Miami FL = `1038`. Aéreos: el `Label` trae el IATA entre `[…]`
  (`[TUC]` → `2835`). **OBS**
- **Hay que mapear IATA y ciudad del cotizador → `Code` de OLA**, con caché
  persistente (se resuelve una vez por destino). **INF**

## 4. Búsqueda de hoteles

- URL: `/buscar/hoteles?des=<Code>&dte=<checkin>.<checkout>&pax=<adultos>`.
  Ej.: `des=1038&dte=2027-01-15.2027-01-22&pax=2`. **OBS**
  **?** cómo se codifican niños y varias habitaciones (`pax` en otros formatos).
- Request 1 (`xhr:target` ausente): shell de la página (JSON con css/js). Request 2:
  `xhr:target=ola-buscador-hoteles-resultado` → **8,4 MB de HTML, 50 hoteles**
  (página 1). **Latencia: 32 s** (OLA consulta sus proveedores en vivo). **OBS**
- Paginación: `pn` (`setParams({pn…})`); orden y moneda: `fc`, `prc`. **OBS**
- Tarjeta `div.hotel` → campos (parser probado: **50/50 OK**):

| Campo | Selector / patrón | Ejemplo |
|-------|-------------------|---------|
| nombre | `.row.nombre` | Holiday Inn Miami Beach - Oceanfront by IHG |
| dirección | `.row.descripcion` | 4333 Collins Ave… |
| estrellas | conteo de `.estrella` (antes de `.hotel-modal-win`) | 3 |
| zona | `.zona` | Miami Beach |
| régimen / habitación | `.instalaciones li.rp` / `li.th` | Sólo alojamiento / Standard room |
| precio venta | `.precio-actual` (`.moneda` + importe `1.613,51`) | USD 1613.51 |
| **NETO AGENCIA**, IVA, gasto de gestión, **TOTAL A PAGAR A OLA** | `table.tarifa-tabla-izq` | 1387.62 / 16.94 / 21.07 / 1425.63 |
| VENTA AGENCIA, IVA a cobrar, **TOTAL A COBRAR AL PASAJERO** | `table.tarifa-tabla-der` | 1613.51 / 64.38 / 1698.96 |
| comisión | `.tarifa-comision` | USD 225.89 |
| **RG 5617** (percepción) | `.tarifa-rg` | USD 392.08 |
| impuestos en destino | `.tarifa-impuestos` | USD 255.36 |
| tarifa por noche | `.tarifas-diarias table` | 324.57 … |
| no reembolsable / bajo petición | `.no-reembolsable` / `.bajo-peticion` | true / true |
| proveedor de origen | `<b style="color:…">` en `.carrito`; `.hotel-ola` = `HBD`/`JNP` | HotelBeds, Webbeds, WelcomeBeds, GoGlobal, World2Meet, Abreu, Iberostar |
| id de mapa | `openGoogleMapCrowd('h257566')` | `h257566` |

- **VENTA = NETO × 1,163** en las 50 tarjetas (comisión fija del 16,3 % sobre el
  neto, que es el PVP sugerido por OLA). **OBS**
- Importes en formato `1.613,51` (punto de miles y coma decimal). **OBS**
- Con el parseo hay que tener cuidado: las fechas de cancelación usan el mismo
  `<b style>` que el proveedor (el selector tiene que ser más estricto). **OBS**

## 5. Búsqueda de aéreos

- URL: `/buscar/aereos?des=<CodeOrig>.<CodeDest>&dte=<ida>.<vuelta>&pax=<adl>.<chd>.<inf>&usd=1`.
  Ej.: `des=2835.2624&dte=2027-01-20.2027-01-27&pax=1.0.0&usd=1`. Solo ida: `tpo=OW`. **OBS**
- Request con `xhr:target=ola-buscador-aereos-resultado` → 1,4 MB, **primeras 10
  tarjetas**. **Latencia: 12,9 s.** **OBS**
- El resto viene paginado: `#aereos-lazy-data` (`data-token`, `data-batch-size=10`,
  `data-offset=10`, `data-total=15`) → `xhr:action=lazy-flight-chunk&token=…&chunk=0`
  → JSON `{"html","cards","chunk"}`, en 0,3 s. **OBS**
- **Bonus:** `script.aereos-filter-index-data` trae un **JSON compacto con TODAS
  las opciones** (`["AR",1961.98,…,720,1140]`: aerolínea, precio, …, duración en
  minutos, hora de salida en minutos). Sirve para un "resumen rápido" sin parsear
  HTML. **OBS** (**?** el significado de las posiciones intermedias)
- Tarjeta `div.vuelo.buscador-vuelo-flyola` → atributos `data-*` (parser probado:
  **15/15 OK**):
  - `data-carrier` (AR), `data-price` (**neto a pagar a OLA**, USD 1961.98),
    `data-min-time` (720 min), `data-min-departure` (1140 = 19:00),
    `data-min-segments`, `data-baggages`, `data-bf-booking-code`,
    `data-bf-selected-trips` (`Economy-1-L_4;…`), `data-bf-currency-prices` (JSON). **OBS**
  - `data-bf-com-by-currency` (HTML url-encoded): **TARIFA 1833,00 · COMISIÓN
    219,96 (12 %) · IMPUESTOS 348,94 · NETO TOTAL 1962**, con el texto "La comisión
    agencia ha sido descontada". **OBS**
  - `data-bf-cambios-cancelaciones-by-currency`: cambio USD 150, devolución no
    permitida. **OBS**
  - Segmentos (texto de la tarjeta): número de vuelo, operador, aeronave, cabina,
    clase (`M`), fare basis (`ML00AAEB`), aeropuertos, horarios y esperas. **OBS**
  - **?** `data-chk=1` no significa "valija despachada incluida" (la tarjeta dice
    que no la incluye). No usar sin confirmar.
- Fuente: Amadeus/FlyOla (`buscador-vuelo-flyola`, `data-owner=2`). **INF**

## 6. Consecuencias para el diseño

1. **Replay HTTP es viable** (sin CSRF, sin captcha, resultados completos en la
   XHR). El único punto abierto es si `ws:id` tiene que ser un socket vivo, y eso
   se resuelve abriendo el Socket.IO desde el cliente (`python-socketio`), algo
   barato. **Prueba en vivo pendiente** (requiere la cuenta).
2. **Login automático con TOTP en el servidor** (decisión del usuario) +
   keep-alive `user-check` cada 600 s.
3. Hoteles: **32 s** por búsqueda → hay que ir **asíncrono / en streaming** en la UI
   ("buscando en OLA…") y cachear agresivo.
4. **Precios ricos:** OLA da neto, comisión, IVA, gasto de gestión y **RG 5617**
   por separado, así que el cotizador puede mostrar la ganancia real sin adivinar.
5. **Muchos hoteles de OLA son de bedbanks** (HotelBeds, WebBeds, …): habrá
   **duplicados con LiteAPI**, y el dedupe por nombre + dirección + estrellas es
   obligatorio.
6. Formato de números AR (`1.613,51`) y textos en `latin-1`/entidades: el parser
   tiene que normalizarlos.

## 7. Seguridad del HAR

- ⚠️ El HAR contiene **usuario y contraseña de OLA en texto plano** (request
  `user-login`) y el `uid` de sesión. **Hay que borrarlo de `Descargas`** después de
  extraer los fixtures, y **cerrar sesión / cambiar la contraseña** si se compartió.
- Los fixtures para tests van **recortados** (3 hoteles, 3 vuelos), sin `ws:id`,
  `token`, `uid`, `booking-code` ni email.
