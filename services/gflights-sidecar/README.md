# gflights sidecar — Google Flights (API interna)

Sidecar HTTP que expone **Google Flights** al Cotizador como fuente de **precio de
referencia** (NO reservable), envolviendo [`fli`](https://github.com/punitarani/fli),
que pega contra la **API interna** de Google Flights por reverse-engineering (no
scraping). Gratis y rápido (segundos). Es el reemplazo recomendado del proveedor
`apify-gflights` (scraper pago), que queda como fallback.

## Contrato HTTP

Mismo estilo que el sidecar de itamx. El server (Next.js) le pega desde
`src/lib/flights/providers/gflights.ts`.

### `POST /search` — una búsqueda por fecha
```jsonc
// request (nombres de campo del dominio del Cotizador)
{
  "origin": "EZE", "destination": "MIA",
  "departureDate": "2026-09-10", "returnDate": "2026-09-20",
  "adults": 1, "children": 0, "infantsInSeat": 0, "infantsOnLap": 0,
  "cabinClass": "economy", "maxStops": 1, "currency": "USD", "market": "US"
}
// response
{
  "itineraries": [
    {
      "price": 615.0, "currency": "USD", "cabinClass": "economy",
      "outbound": { "carrier": "CM", "durationMinutes": 540, "stops": 1,
        "segments": [ { "from": "EZE", "to": "PTY", "departsAt": "2026-09-10T09:00:00",
          "arrivesAt": "2026-09-10T13:00:00", "carrier": "CM", "flightNumber": "CM801" } ] },
      "inbound": null
    }
  ]
}
```

### `POST /price-graph` — forma de precios de un rango (calendario barato)
```jsonc
// request
{ "origin": "EZE", "destination": "MIA", "startDate": "2026-09-01",
  "endDate": "2026-09-30", "cabinClass": "economy", "adults": 1, "currency": "USD" }
// response
{ "days": [ { "date": "2026-09-01", "price": 612.0, "currency": "USD" }, ... ] }
```
Este endpoint es la clave de la **Fase 2** del plan: trae el mes entero en 1 sola
llamada (gratis) para dibujar el heatmap, y después Ignav confirma sólo la fecha
elegida (en vez de loopear Ignav 30 veces).

## Instalar y correr

Requiere Python 3.10+ y [uv](https://docs.astral.sh/uv/).

```bash
cd services/gflights-sidecar
uv run python main.py        # levanta en http://127.0.0.1:8791
```

Probar:
```bash
curl -s http://127.0.0.1:8791/health
curl -s -X POST http://127.0.0.1:8791/search -H "Content-Type: application/json" \
  -d '{"origin":"EZE","destination":"MIA","departureDate":"2026-09-10","currency":"USD"}'
```

Luego, en `.env.local` del proyecto:
```
FLIGHTS_PROVIDERS=ignav,gflights
GFLIGHTS_BASE_URL=http://127.0.0.1:8791
GFLIGHTS_USE_MOCK=false
```

## Notas / límites

- **Es precio de referencia, NO reservable.** La emisión sigue por Ignav.
- **Anti-bot:** la API interna puede responder 429 si se abusa. `fli` reintenta y
  el sidecar propaga el 429 → el proveedor lo mapea a `rate_limit` y el agregador
  lo tolera. Para volumen alto conviene un proxy (ver Fase 3 del plan) o usar el
  fallback `apify-gflights`.
- **maxStops** del dominio (0/1/2) se mapea a `MaxStops` de fli; otros valores → `ANY`.
- **Round-trip:** fli devuelve todos los `legs` juntos; el sidecar los parte en
  ida/vuelta por la fecha de salida. Para itinerarios complejos puede no separar
  perfecto — suficiente para comparar precio de mercado.
