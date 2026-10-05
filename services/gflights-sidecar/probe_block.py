"""Diagnóstico: ¿Google Flights responde, y si no, por qué?

Hace UNA búsqueda cruda (sin pasar por el sidecar) e imprime la versión de `fli`
y lo que devolvió Google. Sirve para separar las dos causas de "no trae nada":

  - responde con vuelos           -> el problema está en el sidecar o en la app.
  - `None` con la versión de PyPI -> Google cambió el formato: probar la versión
    del repo (`uv pip install git+https://github.com/punitarani/fli` en un venv
    aparte, en una ruta CORTA: en Windows la DLL de curl_cffi no carga desde
    rutas largas) y, si anda, fijar ese commit en pyproject.toml.
  - `None` también con la del repo -> bloqueo de la conexión: esperar o probar
    desde otra red.

Uso:  .venv/Scripts/python.exe probe_block.py [ORIGEN DESTINO YYYY-MM-DD]
No hacer ráfagas: una corrida alcanza.
"""

import importlib.metadata as md
import sys
import time

from fli.models import (
    Airport,
    FlightSearchFilters,
    FlightSegment,
    MaxStops,
    PassengerInfo,
    SeatType,
    SortBy,
    TripType,
)
from fli.search import SearchFlights


def main() -> None:
    origin, destination, date = (sys.argv[1:4] + ["EZE", "MIA", "2026-12-09"])[:3] if len(sys.argv) >= 4 else ("EZE", "MIA", "2026-12-09")
    print(f"flights {md.version('flights')} · curl_cffi {md.version('curl_cffi')}")
    filters = FlightSearchFilters(
        trip_type=TripType.ONE_WAY,
        passenger_info=PassengerInfo(adults=1),
        flight_segments=[
            FlightSegment(
                departure_airport=[[Airport[origin], 0]],
                arrival_airport=[[Airport[destination], 0]],
                travel_date=date,
            )
        ],
        seat_type=SeatType.ECONOMY,
        stops=MaxStops.ANY,
        sort_by=SortBy.CHEAPEST,
    )
    started = time.time()
    try:
        results = SearchFlights().search(filters, currency="USD", country="US", language="en")
    except Exception as exc:  # noqa: BLE001
        print(f"EXCEPCION {type(exc).__name__}: {str(exc)[:300]}")
        return
    elapsed = round(time.time() - started, 2)
    if results is None:
        print(f"SIN PAYLOAD en {elapsed}s -> formato cambiado o bloqueo (ver el encabezado)")
    else:
        prices = sorted(r.price for r in results)[:5]
        print(f"OK: {len(results)} vuelos en {elapsed}s · mas baratos {prices}")


if __name__ == "__main__":
    main()
