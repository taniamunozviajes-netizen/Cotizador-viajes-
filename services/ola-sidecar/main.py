"""Sidecar HTTP de solo lectura para OLA Mayorista (`services/ola-sidecar`, :8792).

Expone al cotizador Next.js:
  GET  /health          -> estado de configuración, sesión y caché
  GET  /destinations    -> resolución ciudad/IATA -> Code de OLA
  POST /hotels/search   -> tarifas normalizadas con neto, PVP sugerido, IVA, gasto y RG 5617
  POST /flights/search  -> itinerarios aéreos normalizados con neto OLA, equipaje y condiciones
"""

from __future__ import annotations

import os
import time
import warnings
from contextlib import asynccontextmanager
from typing import Any

import uvicorn
from fastapi import FastAPI, Query
from pydantic import BaseModel, Field

from client import OlaAuthError, OlaChallengeDetectedError, OlaClient, OlaClientError, OlaConfig
from destinations import DestinationResolver
from parsers import (
    build_ola_flight_deeplink,
    build_ola_hotel_deeplink,
    parse_flights_html,
    parse_hotels_html,
)

# pyotp emite InsecureSecretWarning si el secreto TOTP de OLA es de 80 bits (16 chars base32).
warnings.filterwarnings("ignore", message=".*80-bit OTP secret.*")

CACHE_TTL_S = int(os.environ.get("OLA_CACHE_TTL_S", str(30 * 60)))
# Cuántos resultados traer de OLA por búsqueda (más páginas = más hoteles/vuelos, algo más lento).
# Hoteles: páginas de 50 (~1,5 s cada página extra). Aéreos: chunks lazy de 10 (~0,3 s c/u).
HOTELS_MAX_PAGES = int(os.environ.get("OLA_HOTELS_MAX_PAGES", "3"))
FLIGHTS_MAX_LAZY_CHUNKS = int(os.environ.get("OLA_FLIGHTS_MAX_LAZY_CHUNKS", "10"))

SORT_PATTERN = "^(cheapest|recommended)$"

CABIN_MAP: dict[str, str] = {
    "economy": "ECO",
    "premium_economy": "PRE",
    "business": "BUS",
    "first": "FIR",
}


class _TtlCache:
    def __init__(self, ttl_s: int = 1800) -> None:
        self.ttl_s = ttl_s
        self._store: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        hit = self._store.get(key)
        if not hit:
            return None
        expires_at, val = hit
        if time.monotonic() > expires_at:
            self._store.pop(key, None)
            return None
        return val

    def set(self, key: str, value: Any) -> None:
        self._store[key] = (time.monotonic() + self.ttl_s, value)

    def __len__(self) -> int:
        now = time.monotonic()
        return sum(1 for exp, _ in self._store.values() if exp > now)


_config = OlaConfig.from_env()
_client = OlaClient(_config)
_resolver = DestinationResolver(_client, _config.cache_dir)
_cache = _TtlCache(CACHE_TTL_S)
_last_ok_search_ts: float | None = None
_circuit_warning: str | None = None


@asynccontextmanager
async def _lifespan(_: FastAPI):
    yield
    await _client.close()


app = FastAPI(title="ola sidecar", version="0.1.0", lifespan=_lifespan)


class HotelSearchRequest(BaseModel):
    destination: str
    countryCode: str = ""
    destinationCode: int | None = None
    checkIn: str
    checkOut: str
    guests: int = Field(default=2, ge=1, le=12)
    hotelName: str = ""
    currency: str = "USD"
    market: str = "AR"
    # "cheapest" (default) = OLA ordena por "Menor precio" antes de paginar.
    sort: str = Field(default="cheapest", pattern=SORT_PATTERN)
    maxPages: int | None = Field(default=None, ge=1, le=6)


class FlightSearchRequest(BaseModel):
    origin: str
    destination: str
    originCode: int | None = None
    destinationCode: int | None = None
    departureDate: str
    returnDate: str | None = None
    adults: int = Field(default=1, ge=1, le=9)
    children: int = Field(default=0, ge=0, le=8)
    infantsInSeat: int = Field(default=0, ge=0, le=4)
    infantsOnLap: int = Field(default=0, ge=0, le=4)
    cabinClass: str = "economy"
    maxStops: int | None = None
    currency: str = "USD"
    market: str = "AR"
    sort: str = Field(default="cheapest", pattern=SORT_PATTERN)
    maxChunks: int | None = Field(default=None, ge=0, le=20)


def _hotel_price_key(h: dict[str, Any]) -> float:
    for k in ("net", "suggestedSale"):
        v = h.get(k)
        if isinstance(v, (int, float)) and v > 0:
            return float(v)
    return float("inf")


def _dedupe_hotels(hotels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Une páginas de OLA: si un hotel se repite, queda la tarifa más barata."""
    best: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for h in hotels:
        key = str(h.get("hotelId") or h.get("id") or "") or f"{h.get('hotelName')}|{h.get('address')}"
        prev = best.get(key)
        if prev is None:
            order.append(key)
            best[key] = h
        elif _hotel_price_key(h) < _hotel_price_key(prev):
            best[key] = h
    return [best[k] for k in order]


@app.get("/health")
async def health() -> dict[str, Any]:
    configured = bool(_config.username and _config.password and _config.totp_secret)
    return {
        "ok": True,
        "configured": configured,
        "baseUrl": _config.base_url,
        "session": _client.status_summary,
        "cacheEntries": len(_cache),
        "hotelsMaxPages": HOTELS_MAX_PAGES,
        "flightsMaxLazyChunks": FLIGHTS_MAX_LAZY_CHUNKS,
        "lastSearchOkAgeSec": (
            round(time.time() - _last_ok_search_ts, 1) if _last_ok_search_ts else None
        ),
        "circuitWarning": _circuit_warning,
    }


@app.get("/destinations")
async def destinations(
    q: str = Query(..., min_length=2),
    vertical: str = Query("hoteles", pattern="^(hoteles|aereos)$"),
    countryCode: str = Query(""),
) -> dict[str, Any]:
    try:
        if vertical == "hoteles":
            resolved = await _resolver.resolve_hotel_city(q, countryCode)
        else:
            resolved = await _resolver.resolve_flight_iata(q)
        return {"ok": True, "destination": resolved}
    except OlaClientError as exc:
        return {"ok": False, "destination": None, "error": str(exc)}


@app.post("/hotels/search")
async def search_hotels(req: HotelSearchRequest) -> dict[str, Any]:
    global _last_ok_search_ts, _circuit_warning

    max_pages = req.maxPages or HOTELS_MAX_PAGES
    cache_key = (
        f"hotels|{req.destination.strip().lower()}|{req.countryCode.upper()}|"
        f"{req.destinationCode or ''}|{req.checkIn}|{req.checkOut}|"
        f"{req.guests}|{req.hotelName.strip().lower()}|{req.sort}|{max_pages}"
    )
    cached_val = _cache.get(cache_key)
    if cached_val is not None:
        return {**cached_val, "cached": True}

    try:
        dest_code = req.destinationCode
        dest_label = req.destination
        if not dest_code:
            resolved = await _resolver.resolve_hotel_city(req.destination, req.countryCode)
            if not resolved:
                return {
                    "hotels": [],
                    "destinationCode": None,
                    "deepLink": f"{_config.base_url}/svs/hoteles",
                    "warning": f"No se encontró destino OLA para {req.destination!r}",
                }
            dest_code = int(resolved["code"])
            dest_label = str(resolved.get("text") or req.destination)

        pax = str(req.guests)
        deep_link = build_ola_hotel_deeplink(
            base_url=_config.base_url,
            dest_code=dest_code,
            check_in=req.checkIn,
            check_out=req.checkOut,
            pax=pax,
            hotel_name=req.hotelName,
            sort=req.sort,
        )

        raw_html = await _client.fetch_hotels_html(
            dest_code=dest_code,
            check_in=req.checkIn,
            check_out=req.checkOut,
            pax=pax,
            hotel_name=req.hotelName,
            sort=req.sort,
            max_pages=max_pages,
        )
        hotels = parse_hotels_html(
            raw_html,
            base_url=_config.base_url,
            dest_code=dest_code,
            check_in=req.checkIn,
            check_out=req.checkOut,
            pax=pax,
        )
        hotels = _dedupe_hotels(hotels)
        if req.sort == "cheapest":
            hotels.sort(key=_hotel_price_key)

        if raw_html and len(raw_html) > 20_000 and len(hotels) == 0:
            _circuit_warning = "HTML de hoteles recibido sin tarjetas parseadas (posible cambio de markup en OLA)"
        elif hotels:
            _last_ok_search_ts = time.time()
            _circuit_warning = None

        payload = {
            "hotels": hotels,
            "destinationCode": dest_code,
            "destinationLabel": dest_label,
            "deepLink": deep_link,
            "cached": False,
        }
        if hotels:
            _cache.set(cache_key, payload)
        return payload
    except (OlaChallengeDetectedError, OlaAuthError, OlaClientError) as exc:
        return {"hotels": [], "error": str(exc)}


@app.post("/flights/search")
async def search_flights(req: FlightSearchRequest) -> dict[str, Any]:
    global _last_ok_search_ts, _circuit_warning

    infants_total = req.infantsInSeat + req.infantsOnLap
    cabin_code = CABIN_MAP.get(req.cabinClass, "ECO")
    max_chunks = FLIGHTS_MAX_LAZY_CHUNKS if req.maxChunks is None else req.maxChunks
    cache_key = (
        f"flights|{req.origin.upper()}|{req.destination.upper()}|"
        f"{req.originCode or ''}|{req.destinationCode or ''}|"
        f"{req.departureDate}|{req.returnDate or ''}|"
        f"{req.adults}.{req.children}.{infants_total}|{cabin_code}|{req.maxStops}|"
        f"{req.sort}|{max_chunks}"
    )
    cached_val = _cache.get(cache_key)
    if cached_val is not None:
        return {**cached_val, "cached": True}

    try:
        orig_code = req.originCode
        if not orig_code:
            res_orig = await _resolver.resolve_flight_iata(req.origin)
            if not res_orig:
                return {
                    "itineraries": [],
                    "error": f"No se pudo resolver el origen {req.origin!r} en OLA",
                }
            orig_code = int(res_orig["code"])

        dest_code = req.destinationCode
        if not dest_code:
            res_dest = await _resolver.resolve_flight_iata(req.destination)
            if not res_dest:
                return {
                    "itineraries": [],
                    "error": f"No se pudo resolver el destino {req.destination!r} en OLA",
                }
            dest_code = int(res_dest["code"])

        deep_link = build_ola_flight_deeplink(
            base_url=_config.base_url,
            orig_code=orig_code,
            dest_code=dest_code,
            departure_date=req.departureDate,
            return_date=req.returnDate,
            adults=req.adults,
            children=req.children,
            infants=infants_total,
            cabin_code=cabin_code,
            usd=True,
        )

        chunks = await _client.fetch_flights_html(
            orig_code=orig_code,
            dest_code=dest_code,
            departure_date=req.departureDate,
            return_date=req.returnDate,
            adults=req.adults,
            children=req.children,
            infants=infants_total,
            cabin_code=cabin_code,
            usd=True,
            max_lazy_chunks=max_chunks,
        )
        itineraries = parse_flights_html(
            chunks,
            base_url=_config.base_url,
            orig_code=orig_code,
            dest_code=dest_code,
            departure_date=req.departureDate,
            return_date=req.returnDate,
            adults=req.adults,
            children=req.children,
            infants=infants_total,
            cabin_class=req.cabinClass,
            cabin_code=cabin_code,
        )

        if req.maxStops is not None:
            itineraries = [
                it
                for it in itineraries
                if it["outbound"]["stops"] <= req.maxStops
                and (it["inbound"] is None or it["inbound"]["stops"] <= req.maxStops)
            ]

        # OLA ya entrega los aéreos ordenados por precio (orden "PRC" del portal) pero
        # los chunks lazy pueden intercalar; se garantiza el orden ascendente acá.
        if req.sort == "cheapest":
            itineraries.sort(key=lambda it: float(it.get("price") or 0) or float("inf"))

        total_bytes = sum(len(c) for c in chunks)
        if total_bytes > 20_000 and len(itineraries) == 0 and req.maxStops is None:
            _circuit_warning = "HTML de aéreos recibido sin tarjetas parseadas (posible cambio de markup en OLA)"
        elif itineraries:
            _last_ok_search_ts = time.time()
            _circuit_warning = None

        payload = {
            "itineraries": itineraries,
            "originCode": orig_code,
            "destinationCode": dest_code,
            "deepLink": deep_link,
            "cached": False,
        }
        if itineraries:
            _cache.set(cache_key, payload)
        return payload
    except (OlaChallengeDetectedError, OlaAuthError, OlaClientError) as exc:
        return {"itineraries": [], "error": str(exc)}


if __name__ == "__main__":
    port = int(os.environ.get("OLA_SIDECAR_PORT", "8792"))
    uvicorn.run(app, host="127.0.0.1", port=port)
