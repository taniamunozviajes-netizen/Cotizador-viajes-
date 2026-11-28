"""
Sidecar HTTP de gflights (Google Flights, API INTERNA) para el Cotizador.

Envuelve `fli` (punitarani/fli), que pega contra la API interna de Google Flights
por reverse-engineering (NO scraping): gratis, rápido (segundos) y menos frágil
que scrapear HTML. Mismo patrón de sidecar que itamx.

Endpoints:
  POST /search       -> { itineraries: [...] }              (una búsqueda por fecha)
  POST /price-graph  -> { days: [{date, price, currency}] } (rango de fechas: la
                        "forma" del mes en 1 sola llamada, para el calendario barato)

Precio de REFERENCIA (Google Flights): NO reservable. El resto de la app usa esto
para comparar mercado y para explorar fechas barato; la reserva/emisión sigue por
Ignav.

Instalar y correr (ver README):
  cd services/gflights-sidecar
  uv run python main.py            # http://127.0.0.1:8791
"""

from __future__ import annotations

import datetime as dt
import os
import time
from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

from fli.models import (
    Airport,
    DateSearchFilters,
    FlightSearchFilters,
    FlightSegment,
    MaxStops,
    PassengerInfo,
    SeatType,
    SortBy,
    TripType,
)
from fli.search import SearchDates, SearchFlights

app = FastAPI(title="gflights sidecar", version="1.0.0")

# Cabina del dominio -> SeatType de fli.
CABIN_MAP = {
    "economy": SeatType.ECONOMY,
    "premium_economy": SeatType.PREMIUM_ECONOMY,
    "business": SeatType.BUSINESS,
    "first": SeatType.FIRST,
}

# maxStops del dominio -> MaxStops de fli (nombres reales del enum, fli 0.9.x).
STOPS_MAP = {
    0: MaxStops.NON_STOP,
    1: MaxStops.ONE_STOP_OR_FEWER,
    2: MaxStops.TWO_OR_FEWER_STOPS,
}


class SearchRequest(BaseModel):
    origin: str
    destination: str
    departureDate: str
    returnDate: str | None = None
    adults: int = 1
    children: int = 0
    infantsInSeat: int = 0
    infantsOnLap: int = 0
    cabinClass: str = "economy"
    maxStops: int | None = None
    market: str = "US"  # Punto de venta por defecto: US
    currency: str = "USD"


class PriceGraphRequest(BaseModel):
    origin: str
    destination: str
    startDate: str
    endDate: str
    cabinClass: str = "economy"
    adults: int = 1
    children: int = 0
    infantsInSeat: int = 0
    infantsOnLap: int = 0
    currency: str = "USD"
    market: str = "US"
    # Largo del viaje en días (round-trip). None/0 = one-way (solo fecha de ida).
    stayDays: int | None = None


# --- helpers ---------------------------------------------------------------

def _airport(code: str) -> Any:
    """Código IATA -> enum Airport de fli. Lanza si el código no existe."""
    return Airport[code.strip().upper()]


def _seat(cabin: str) -> Any:
    return CABIN_MAP.get(cabin, SeatType.ECONOMY)


def _pax(req: Any) -> PassengerInfo:
    """Todos los pasajeros del pedido (búsqueda, calendario y matriz): el precio que
    devuelve Google es el TOTAL del grupo. Antes calendario y matriz mandaban solo
    adultos y sus celdas no eran comparables con la verificación."""
    return PassengerInfo(
        adults=max(1, req.adults),
        children=req.children,
        infants_in_seat=req.infantsInSeat,
        infants_on_lap=req.infantsOnLap,
    )


def _dt(value: Any) -> str:
    """datetime de fli -> ISO local sin zona ('2026-09-10T22:10:00')."""
    if value is None:
        return ""
    try:
        return value.strftime("%Y-%m-%dT%H:%M:%S")
    except AttributeError:
        return str(value)


def _iata(airport: Any) -> str:
    """Enum Airport de fli -> código IATA. `.name` es el código ('JFK'); `.value`
    es el nombre largo del aeropuerto."""
    return getattr(airport, "name", None) or str(airport)


def _leg_from_fli_legs(legs: list[Any]) -> dict[str, Any]:
    """Los `legs` de fli son segmentos: los agrupamos en UN tramo del dominio."""
    segments = []
    total_dur = 0
    for lg in legs:
        dur = getattr(lg, "duration", None)
        if isinstance(dur, (int, float)):
            total_dur += dur
        airline = getattr(lg, "airline", None)
        segments.append(
            {
                "from": _iata(getattr(lg, "departure_airport", "")),
                "to": _iata(getattr(lg, "arrival_airport", "")),
                "departsAt": _dt(getattr(lg, "departure_datetime", None)),
                "arrivesAt": _dt(getattr(lg, "arrival_datetime", None)),
                # code IATA de la aerolínea ('.name' = 'AA'); '.value' = nombre.
                "carrier": getattr(airline, "name", None) or str(airline or ""),
                "operatingCarrier": getattr(airline, "value", None),
                "flightNumber": getattr(lg, "flight_number", None),
                "aircraft": None,
                "durationMinutes": dur if isinstance(dur, (int, float)) else None,
            }
        )
    return {
        "carrier": segments[0]["carrier"] if segments else "—",
        "durationMinutes": total_dur or None,
        "stops": max(0, len(segments) - 1),
        "segments": segments,
    }


def _pair_price(out_res: Any, in_res: Any) -> float | None:
    """Precio TOTAL del itinerario.

    En round-trip, el precio de la ida (`out_res.price`) es el "desde" de esa ida:
    el total real de cada par (ida, vuelta) viene en la VUELTA (`in_res.price`).
    Usar el de la ida mostraba todos los pares al precio del más barato.
    """
    in_price = getattr(in_res, "price", None) if in_res is not None else None
    if isinstance(in_price, (int, float)) and in_price > 0:
        return float(in_price)
    out_price = getattr(out_res, "price", None)
    return float(out_price) if isinstance(out_price, (int, float)) else None


def _pair_token(out_res: Any, in_res: Any) -> Any:
    """Token que identifica el PAR elegido: el de la vuelta en round-trip (el de la
    ida es compartido por todas sus vueltas), el de la ida en one-way."""
    in_token = getattr(in_res, "booking_token", None) if in_res is not None else None
    return in_token or getattr(out_res, "booking_token", None)


def _itinerary_from_result(out_res: Any, in_res: Any, currency: str) -> dict[str, Any] | None:
    """Arma un itinerario del contrato a partir de FlightResult(s) de fli.
    `in_res` es None en one-way; en round-trip es el resultado del tramo de vuelta."""
    out_legs = getattr(out_res, "legs", None) or []
    in_legs = getattr(in_res, "legs", None) or [] if in_res is not None else []
    price = _pair_price(out_res, in_res)
    if not price or price <= 0 or not out_legs:
        return None
    return {
        "price": float(price),
        # fli ya devuelve el precio en la moneda pedida; usamos la del resultado.
        "currency": getattr(out_res, "currency", None) or currency,
        "ref": _pair_token(out_res, in_res),
        "bookingUrl": "",
        "requiresSelfTransfer": bool(getattr(out_res, "self_transfer", False)),
        "outbound": _leg_from_fli_legs(out_legs),
        "inbound": _leg_from_fli_legs(in_legs) if in_legs else None,
    }


# --- endpoints -------------------------------------------------------------

@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "engine": "fli"}


# Expansión de opciones de vuelta en round-trip. 3 = balance velocidad/variedad
# (el más barato es idéntico con top_n 1..5; ver benchmark). One-way lo ignora.
ROUND_TRIP_TOP_N = 3
# Esperas (s) entre reintentos cuando Google responde sin payload.
NO_PAYLOAD_RETRY_DELAYS = (1.5, 4.0)


class GoogleNoPayload(RuntimeError):
    """Google respondió sin datos: bloqueo blando, no 'sin vuelos'."""


def _build_search_filters(req: SearchRequest) -> tuple[FlightSearchFilters, bool]:
    """Arma los FlightSearchFilters de fli desde un SearchRequest del dominio."""
    round_trip = bool(req.returnDate)
    segments = [
        FlightSegment(
            departure_airport=[[_airport(req.origin), 0]],
            arrival_airport=[[_airport(req.destination), 0]],
            travel_date=req.departureDate,
        )
    ]
    if round_trip:
        segments.append(
            FlightSegment(
                departure_airport=[[_airport(req.destination), 0]],
                arrival_airport=[[_airport(req.origin), 0]],
                travel_date=req.returnDate,
            )
        )
    filters = FlightSearchFilters(
        trip_type=TripType.ROUND_TRIP if round_trip else TripType.ONE_WAY,
        passenger_info=_pax(req),
        flight_segments=segments,
        seat_type=_seat(req.cabinClass),
        stops=STOPS_MAP.get(req.maxStops, MaxStops.ANY),
        sort_by=SortBy.CHEAPEST,
    )
    return filters, round_trip


def _run_search(req: SearchRequest) -> tuple[SearchFlights, FlightSearchFilters, list[Any]]:
    """Crea el client, corre la búsqueda y devuelve (client, filters, flights).
    El client conserva la sesión capturada (necesaria para get_booking_options).
    currency + country (POS) son CLAVE: sin ellos fli infiere la región por
    IP/locale y devuelve otra moneda (ej. ARS)."""
    filters, _ = _build_search_filters(req)
    # Google a veces responde SIN payload (bloqueo blando tras ráfagas): fli lo
    # devuelve como None en ~0,2 s. No es "sin vuelos": se reintenta con un client
    # nuevo y, si persiste, se informa como bloqueo (GoogleNoPayload).
    for attempt in range(len(NO_PAYLOAD_RETRY_DELAYS) + 1):
        client = SearchFlights()
        flights = client.search(
            filters,
            top_n=ROUND_TRIP_TOP_N,
            currency=(req.currency or "USD"),
            country=(req.market or "US"),
            language="en",
        )
        if flights is not None:
            return client, filters, flights
        if attempt < len(NO_PAYLOAD_RETRY_DELAYS):
            time.sleep(NO_PAYLOAD_RETRY_DELAYS[attempt])
    raise GoogleNoPayload("Google no devolvio resultados (posible bloqueo temporal)")


def _search_dates(filters: DateSearchFilters, currency: str, market: str | None) -> list[Any]:
    """SearchDates con el mismo criterio que `_run_search`: `None` es Google sin
    payload (bloqueo), no "sin precios". Se reintenta y, si persiste, se informa
    como bloqueo en vez de devolver un calendario vacío."""
    for attempt in range(len(NO_PAYLOAD_RETRY_DELAYS) + 1):
        results = SearchDates().search(
            filters, currency=(currency or "USD"), country=(market or "US"), language="en"
        )
        if results is not None:
            return results
        if attempt < len(NO_PAYLOAD_RETRY_DELAYS):
            time.sleep(NO_PAYLOAD_RETRY_DELAYS[attempt])
    raise GoogleNoPayload("Google no devolvio precios (posible bloqueo temporal)")


def _split_result(f: Any) -> tuple[Any, Any]:
    """one-way: FlightResult. round-trip: tupla (ida, vuelta)."""
    if isinstance(f, tuple):
        return f[0], (f[1] if len(f) > 1 else None)
    return f, None


@app.post("/search")
def search(req: SearchRequest) -> dict[str, Any]:
    try:
        _, _, flights = _run_search(req)
    except GoogleNoPayload as exc:
        return {"itineraries": [], "error": str(exc)[:300], "blocked": True}
    except Exception as exc:  # noqa: BLE001
        return {"itineraries": [], "error": str(exc)[:300]}

    itineraries = []
    for f in flights:
        out_res, in_res = _split_result(f)
        it = _itinerary_from_result(out_res, in_res, req.currency)
        if it is None:
            continue
        it["cabinClass"] = req.cabinClass.lower()
        itineraries.append(it)
    return {"itineraries": itineraries}


class BookingLinksRequest(SearchRequest):
    # booking_token del itinerario elegido (lo que el mapper TS guarda como
    # providerRef). Se re-ejecuta la búsqueda y se matchea por este token.
    ref: str


def _map_booking_option(o: Any) -> dict[str, Any]:
    return {
        "providerName": getattr(o, "vendor_name", None) or getattr(o, "vendor_code", "") or "",
        "providerType": "airline" if getattr(o, "is_airline_direct", False) else "ota",
        "fareName": getattr(o, "fare_name", None),
        "price": getattr(o, "price", None),
        "currency": getattr(o, "currency", None),
        "url": getattr(o, "booking_url", None) or getattr(o, "google_click_url", None) or "",
    }


@app.post("/booking-links")
def booking_links(req: BookingLinksRequest) -> dict[str, Any]:
    """Resuelve los links de reserva (OTA/aerolínea) de un itinerario.

    OJO: Google solo devuelve opciones para round-trip; en one-way responde
    `ErrorResponse` (0 opciones) y el llamador cae al deep link. Se re-ejecuta la
    búsqueda (el booking_token es estable) para reconstruir el FlightResult y su
    sesión, requeridos por get_booking_options.
    """
    try:
        client, filters, flights = _run_search(req)
    except Exception as exc:  # noqa: BLE001
        return {"options": [], "error": str(exc)[:300]}

    # Matchear el PAR exacto por su token (vuelta en round-trip, ida en one-way).
    # Se acepta también el token de la ida (refs guardados antes del fix).
    match = None
    for f in flights:
        out_res, in_res = _split_result(f)
        if str(_pair_token(out_res, in_res) or "") == req.ref:
            match = f
            break
    if match is None:
        for f in flights:
            out_res, _ = _split_result(f)
            if str(getattr(out_res, "booking_token", "")) == req.ref:
                match = f
                break
    if match is None:
        return {"options": []}  # no se encontró (token viejo, cambió disponibilidad)

    try:
        opts = client.get_booking_options(
            match, filters, currency=(req.currency or "USD"), country=(req.market or "US"), language="en"
        )
    except Exception as exc:  # noqa: BLE001
        return {"options": [], "error": str(exc)[:300]}

    seen = set()
    options = []
    for o in opts or []:
        m = _map_booking_option(o)
        key = (m["providerName"], m["url"], m["price"])
        if not m["url"] or key in seen:
            continue
        seen.add(key)
        options.append(m)
    options.sort(key=lambda x: (x["price"] is None, x["price"] or 0))
    return {"options": options}


@app.post("/price-graph")
def price_graph(req: PriceGraphRequest) -> dict[str, Any]:
    """Forma de precios por día en [startDate, endDate], en 1 llamada (fli dates)."""
    try:
        round_trip = bool(req.stayDays and req.stayDays > 0)
        segments = [
            FlightSegment(
                departure_airport=[[_airport(req.origin), 0]],
                arrival_airport=[[_airport(req.destination), 0]],
                travel_date=req.startDate,
            )
        ]
        if round_trip:
            # La vuelta arranca stayDays después de la ida (largo de viaje fijo).
            segments.append(
                FlightSegment(
                    departure_airport=[[_airport(req.destination), 0]],
                    arrival_airport=[[_airport(req.origin), 0]],
                    travel_date=req.startDate,
                )
            )
        filters = DateSearchFilters(
            trip_type=TripType.ROUND_TRIP if round_trip else TripType.ONE_WAY,
            passenger_info=_pax(req),
            flight_segments=segments,
            from_date=req.startDate,
            to_date=req.endDate,
            seat_type=_seat(req.cabinClass),
            duration=req.stayDays if round_trip else None,
        )
        results = _search_dates(filters, req.currency, req.market)
    except GoogleNoPayload as exc:
        return {"days": [], "error": str(exc)[:300], "blocked": True}
    except Exception as exc:  # noqa: BLE001
        return {"days": [], "error": str(exc)[:300]}

    days = []
    for dp in results:
        price = getattr(dp, "price", None)
        date = getattr(dp, "date", None)
        # fli entrega `date` como tupla (fecha_ida[, fecha_vuelta]); tomamos la ida.
        if isinstance(date, (tuple, list)):
            date = date[0] if date else None
        if not price or price <= 0 or not date:
            continue
        days.append(
            {
                "date": date.strftime("%Y-%m-%d") if hasattr(date, "strftime") else str(date)[:10],
                "price": float(price),
                "currency": getattr(dp, "currency", None) or req.currency,
            }
        )
    return {"days": days}


class MatrixRequest(BaseModel):
    origin: str
    destination: str
    # Fechas de ida (filas) y de vuelta (columnas) de la grilla, YYYY-MM-DD.
    outboundDates: list[str]
    returnDates: list[str]
    cabinClass: str = "economy"
    adults: int = 1
    children: int = 0
    infantsInSeat: int = 0
    infantsOnLap: int = 0
    currency: str = "USD"
    market: str = "US"


def _parse_date(s: str) -> dt.date:
    y, m, d = map(int, s[:10].split("-"))
    return dt.date(y, m, d)


@app.post("/matrix")
def matrix(req: MatrixRequest) -> dict[str, Any]:
    """Matriz de precios IDA×VUELTA real.

    fli (SearchDates con `duration`=noches) devuelve, para un rango de fechas de
    ida, el par (ida, vuelta) más barato con esa estadía exacta. Una matriz
    ida×vuelta se arma llamando UNA vez por cada largo de estadía necesario:
    stays = { (vuelta - ida) : ida en filas, vuelta en columnas, vuelta > ida }.
    Cada llamada llena la "diagonal" de celdas con esa estadía. Total de llamadas
    a fli = cantidad de estadías distintas (chico: una grilla 7×7 ≈ ≤13).
    """
    out_set = set(req.outboundDates)
    ret_set = set(req.returnDates)
    if not out_set or not ret_set:
        return {"cells": []}

    out_dates = sorted(_parse_date(s) for s in out_set)
    out_min, out_max = out_dates[0].isoformat(), out_dates[-1].isoformat()

    # Estadías (en noches) necesarias para cubrir todos los pares válidos.
    stays = sorted(
        {
            (_parse_date(r) - _parse_date(d)).days
            for d in out_set
            for r in ret_set
            if _parse_date(r) > _parse_date(d)
        }
    )

    seat = _seat(req.cabinClass)
    pax = _pax(req)
    cells: dict[tuple[str, str], dict[str, Any]] = {}
    blocked_stays = 0

    for stay in stays:
        try:
            segments = [
                FlightSegment(
                    departure_airport=[[_airport(req.origin), 0]],
                    arrival_airport=[[_airport(req.destination), 0]],
                    travel_date=out_min,
                ),
                FlightSegment(
                    departure_airport=[[_airport(req.destination), 0]],
                    arrival_airport=[[_airport(req.origin), 0]],
                    travel_date=out_min,
                ),
            ]
            filters = DateSearchFilters(
                trip_type=TripType.ROUND_TRIP,
                passenger_info=pax,
                flight_segments=segments,
                from_date=out_min,
                to_date=out_max,
                seat_type=seat,
                duration=stay,
            )
            results = _search_dates(filters, req.currency, req.market)
        except GoogleNoPayload:
            blocked_stays += 1
            continue
        except Exception:  # noqa: BLE001 — una estadía que falla no tira toda la matriz
            continue

        for dp in results:
            price = getattr(dp, "price", None)
            date = getattr(dp, "date", None)
            if not price or price <= 0 or not date:
                continue
            # fli entrega `date` como tupla (fecha_ida, fecha_vuelta) en round-trip.
            if isinstance(date, (tuple, list)):
                dep = date[0]
                ret = date[1] if len(date) > 1 else None
            else:
                dep, ret = date, None
            dep_s = dep.strftime("%Y-%m-%d") if hasattr(dep, "strftime") else str(dep)[:10]
            # Si fli no da la vuelta, se deriva de la estadía (duration=stay).
            if ret is not None and hasattr(ret, "strftime"):
                ret_s = ret.strftime("%Y-%m-%d")
            elif ret is not None:
                ret_s = str(ret)[:10]
                _ = ret_s
            else:
                ret_s = (_parse_date(dep_s) + dt.timedelta(days=stay)).isoformat()
            if dep_s in out_set and ret_s in ret_set:
                key = (dep_s, ret_s)
                cur = getattr(dp, "currency", None) or req.currency
                prev = cells.get(key)
                if prev is None or float(price) < prev["price"]:
                    cells[key] = {"price": float(price), "currency": cur}

    out = [
        {
            "outboundDate": k[0],
            "returnDate": k[1],
            "price": v["price"],
            "currency": v["currency"],
        }
        for k, v in cells.items()
    ]
    if not out and stays and blocked_stays == len(stays):
        return {
            "cells": [],
            "error": "Google no devolvio precios (posible bloqueo temporal)",
            "blocked": True,
        }
    return {"cells": out}


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("GFLIGHTS_SIDECAR_PORT", "8791"))
    uvicorn.run(app, host="127.0.0.1", port=port)
