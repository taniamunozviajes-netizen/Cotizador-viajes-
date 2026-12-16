# ola-sidecar

Sidecar HTTP local (`127.0.0.1:8792`) de **solo lectura** para consultar
disponibilidad de **hoteles (`Ola Click`)** y **aéreos (`FlyOla / Amadeus`)**
en el portal B2B de OLA Mayorista (`www.ola.com.ar`), usando la cuenta de agencia
de Travel One con login TOTP automático.

## Reglas de seguridad operativas

1. **Solo búsqueda, nunca reserva:** `guard.py` impone una lista blanca cerrada de
   rutas (`/`, `/svs/*`, `/buscar/hoteles`, `/buscar/aereos`) y `xhr:action`
   (`user-login`, `user-check`, `user-refresh`, `inc-search`, `lazy-flight-chunk`).
   Cualquier intento de invocar `/carrito`, reservas o acciones fuera de lista lanza
   `OlaReadOnlyViolation` antes de abrir red.
2. **Sin reintentos ciegos de login:** si OLA devuelve `INVALID_ACCOUNT`,
   `INVALID_SECOND_FACTOR`, `EXPIRED_PASSWORD` o `loginAttemptsExceeded`, el sidecar
   bloquea nuevos intentos en memoria para no bloquear la cuenta de la agencia.
3. **Ritmo humano:** concurrencia máxima = 1 búsqueda simultánea (`asyncio.Lock`) +
   caché en memoria de 30 minutos (`OLA_CACHE_TTL_S=1800`) + reutilización de sesión
   persistida en `.cache/ola-sidecar/session.json` (excluido de git).
4. **Secretos fuera del repositorio:** configurar `services/ola-sidecar/.env`
   (`OLA_USER`, `OLA_PASS`, `OLA_TOTP_SECRET`, `OLA_TOTP_DIGITS`, `OLA_TOTP_PERIOD`,
   `OLA_TOTP_ALGORITHM`). Ningún log imprime credenciales, códigos TOTP ni cookies.

## Instalación y ejecución

```powershell
python -m venv services/ola-sidecar/.venv
services/ola-sidecar/.venv/Scripts/python.exe -m pip install -e "services/ola-sidecar[dev]"
services/ola-sidecar/.venv/Scripts/python.exe services/ola-sidecar/main.py
```

O junto con los demás sidecars desde la raíz:

```powershell
./services/start-sidecars.ps1
```

## Endpoints

- `GET /health` → estado de configuración, sesión Socket.IO/HTTP y entradas en caché.
- `GET /destinations?vertical=hoteles|aereos&q=Miami&countryCode=US` → resuelve `Code` de OLA.
- `POST /hotels/search` → devuelve `hotels[]` con `net`, `suggestedSale`, `taxes` (`ivaAgency`, `managementFee`, `rg5617`, `destinationTaxes`), `refundable`, `onRequest`, `supplier` y `bookingUrl` ("Ver en OLA").
- `POST /flights/search` → devuelve `itineraries[]` con `price` (neto OLA en USD), `outbound`, `inbound`, `bags`, `fareBreakdown`, `conditions` y `bookingUrl` ("Ver en OLA").

### Cantidad de resultados y orden "más barato"

- Por defecto (`sort: "cheapest"`) el sidecar le pide a OLA el orden **Menor precio**
  (hoteles: `sf=PRC&st=ASC`, el mismo que el selector del portal), así las páginas que
  se traen son las más baratas de todo el inventario y no solo de la página 1. Aéreos:
  OLA ya ordena por precio (`PRC`); el sidecar reordena tras unir los chunks lazy.
  `sort: "recommended"` respeta el orden por defecto de OLA en hoteles.
- Hoteles: `OLA_HOTELS_MAX_PAGES` (default `3` = hasta 150 hoteles; tope 6). Cada
  página extra de 50 tarda ~1,5 s porque OLA reutiliza la búsqueda. Por request:
  `maxPages`. Los hoteles repetidos entre páginas quedan con su tarifa más barata.
- Aéreos: `OLA_FLIGHTS_MAX_LAZY_CHUNKS` (default `10` = hasta 110 itinerarios; tope 20),
  chunks de 10 a ~0,3 s c/u. Por request: `maxChunks`.
