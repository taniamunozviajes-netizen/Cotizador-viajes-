"""
Sidecar HTTP de itamx (ITA Matrix) para el Cotizador.

Usa itamx como LIBRERÍA (no el CLI): `itamx.client.MatrixClient` hace una sola
llamada HTTP por búsqueda (con caché en disco), y soporta `currency` y
`sales_city` (punto de venta). Esto último es la razón del refactor: el CLI
`flex` NO exponía currency/sales-city, pero la librería core SÍ. Así el
calendario también sale en USD + POS elegido.

Endpoints:
  POST /search    -> { itineraries: [...] }  (una búsqueda por fecha)
  POST /calendar  -> { days: [{date, price, currency, carrier}] }  (rango de fechas,
                     una llamada por fecha en paralelo)

Precio de REFERENCIA (Google Flights / ITA Matrix): NO reservable.

Instalar y correr (ver README):
  # itamx entra como dependencia del proyecto (pyproject.toml, git)
  uv run python main.py            # http://127.0.0.1:8790
"""

from __future__ import annotations

import datetime as dt
import os
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

from itamx.client import MatrixClient, _normalize_cabin
from itamx.core import serialize_solution, sorted_solutions
from itamx.keyfetch import get_api_key
from itamx.search_builder import build_pax_count, build_trip_slices

app = FastAPI(title="itamx sidecar", version="2.0.0")

# Concurrencia del calendario (búsquedas Matrix simultáneas).
CAL_WORKERS = int(os.environ.get("ITAMX_CAL_WORKERS", "8"))
# Calendario nativo: días de salida por llamada. ITA resume solo sus soluciones
# más baratas de TODA la ventana, así que una ventana larga deja fechas vacías
# (medido 2026-10-04, EZE-MIA 20 días: 1 llamada = 4 fechas; tramos de 3 = 20).
CAL_NATIVE_CHUNK_DAYS = max(1, int(os.environ.get("ITAMX_CAL_NATIVE_CHUNK_DAYS", "3")))

# Cabina del dominio -> cabina de Matrix.
CABIN_MAP = {
    "economy": "COACH",
    "premium_economy": "PREMIUM_COACH",
    "business": "BUSINESS",
    "first": "FIRST",
}

_DESIGNATOR = re.compile(r"^([A-Z0-9]{2})\s*(\d+)$")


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
    market: str | None = None  # no usado (compat)
    currency: str = "USD"
    salesCity: str | None = None


class CalendarRequest(BaseModel):
    origin: str
    destination: str
    startDate: str
    days: int = 30
    cabinClass: str = "economy"
    maxStops: int | None = None
    stayDays: int | None = None  # largo del viaje (round-trip); None/0 = one-way
    adults: int = 1
    currency: str = "USD"
    salesCity: str | None = None


class CalendarNativeRequest(BaseModel):
    """Modo calendario NATIVO de ITA (mes x noches en UNA llamada).

    Usa el summarizer `calendar` sobre el mismo /v1/search: startDate/endDate =
    ventana de fechas de salida; nightsMin/nightsMax = rango de duracion (layover).
    Devuelve filas (departureDate, nights, price). Ver PLAN-ITA-CALENDAR-NATIVO.md.
    """

    origin: str
    destination: str
    startDate: str
    endDate: str
    nightsMin: int = 7
    nightsMax: int = 7
    cabinClass: str = "economy"
    maxStops: int | None = None
    adults: int = 1
    children: int = 0
    infantsInSeat: int = 0
    infantsOnLap: int = 0
    currency: str = "USD"
    salesCity: str | None = None


# --- helpers de normalización ----------------------------------------------

def _local_dt(value: Any) -> str:
    """'2026-09-10T13:10-03:00' -> '2026-09-10T13:10:00' (local, sin zona)."""
    if not value:
        return ""
    s = str(value)
    if "T" not in s:
        return s
    date, _, time = s.partition("T")
    m = re.match(r"(\d{2}:\d{2}(?::\d{2})?)", time)
    hhmm = m.group(1) if m else time
    if len(hhmm) == 5:
        hhmm += ":00"
    return f"{date}T{hhmm}"


def _split_designator(desig: str) -> tuple[str, str | None]:
    m = _DESIGNATOR.match((desig or "").strip())
    if m:
        return m.group(1), m.group(2)
    return (desig or "")[:2].upper(), None


def _currency_of(display: Any) -> str | None:
    m = re.match(r"\s*([A-Za-z]{3})", str(display or ""))
    return m.group(1).upper() if m else None


def _shift_date(date_str: str, days: int) -> str:
    y, m, d = map(int, date_str.split("-"))
    return (dt.date(y, m, d) + dt.timedelta(days=days)).isoformat()


def _leg(sl: dict[str, Any]) -> dict[str, Any]:
    flights = sl.get("flights") or []
    carrier_code, fno = _split_designator(str(flights[0])) if flights else ("", None)
    dur = sl.get("duration_minutes")
    return {
        "carrier": carrier_code or "—",
        "durationMinutes": dur,
        "stops": sl.get("stops", max(0, len(flights) - 1)),
        "segments": [
            {
                "from": sl.get("source"),
                "to": sl.get("destination"),
                "departsAt": _local_dt(sl.get("departure")),
                "arrivesAt": _local_dt(sl.get("arrival")),
                "carrier": carrier_code,
                "operatingCarrier": None,
                "flightNumber": fno,
                "aircraft": None,
                "durationMinutes": dur,
            }
        ],
    }


# --- búsqueda con la librería ----------------------------------------------

def _do_search(
    client: MatrixClient,
    *,
    origin: str,
    destination: str,
    depart: str,
    ret: str | None,
    cabin: str,
    max_stops: int | None,
    adults: int,
    children: int = 0,
    infants_seat: int = 0,
    infants_lap: int = 0,
    currency: str | None,
    sales_city: str | None,
    page_size: int,
) -> list[dict[str, Any]]:
    slices = build_trip_slices(
        origin=origin.upper(), destination=destination.upper(), depart=depart, ret=ret
    )
    pax = build_pax_count(
        adults=max(1, adults),
        children=children,
        infants_seat=infants_seat,
        infants_lap=infants_lap,
    )
    # Matrix NO acepta sorts="price" (error "cannot sort by price"): se pide
    # "default" y el orden por precio se hace del lado cliente (sorted_solutions).
    raw = client.search(
        slices=slices,
        pax=pax,
        cabin=cabin,
        max_stops=max_stops,
        page_size=page_size,
        currency=currency or None,
        sales_city=sales_city or None,
        sorts="default",
    )
    if isinstance(raw, dict) and raw.get("error"):
        raise RuntimeError(str(raw["error"].get("message", "matrix error"))[:200])
    _, sols = sorted_solutions(raw, sort="price")
    return [serialize_solution(s) for s in sols]


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "itamx": True, "mode": "library"}


@app.post("/search")
def search(req: SearchRequest) -> dict[str, Any]:
    cabin = CABIN_MAP.get(req.cabinClass, "COACH")
    try:
        with MatrixClient() as client:
            sols = _do_search(
                client,
                origin=req.origin,
                destination=req.destination,
                depart=req.departureDate,
                ret=req.returnDate,
                cabin=cabin,
                max_stops=req.maxStops,
                adults=req.adults,
                children=req.children,
                infants_seat=req.infantsInSeat,
                infants_lap=req.infantsOnLap,
                currency=req.currency,
                sales_city=req.salesCity,
                page_size=30,
            )
    except Exception as exc:  # noqa: BLE001
        return {"itineraries": [], "error": str(exc)[:300]}

    itineraries = []
    for s in sols:
        pv = s.get("price_value")
        slices = s.get("slices") or []
        if not pv or pv <= 0 or not slices:
            continue
        itineraries.append(
            {
                "price": pv,
                "currency": req.currency or _currency_of(s.get("price")),
                "cabinClass": req.cabinClass.lower(),
                "ref": s.get("id"),
                "outbound": _leg(slices[0]),
                "inbound": _leg(slices[1]) if len(slices) > 1 else None,
            }
        )
    return {"itineraries": itineraries}


@app.post("/calendar")
def calendar(req: CalendarRequest) -> dict[str, Any]:
    """Calendario de precios: una búsqueda Matrix por fecha, en paralelo."""
    cabin = CABIN_MAP.get(req.cabinClass, "COACH")
    days = max(1, min(req.days, 60))
    dates = [_shift_date(req.startDate, i) for i in range(days)]
    stay = req.stayDays if req.stayDays else 0

    try:
        get_api_key()  # calienta la key (evita fetch concurrente en cada hilo)
        with MatrixClient() as client:

            def one(depart: str) -> dict[str, Any] | None:
                ret = _shift_date(depart, stay) if stay else None
                try:
                    sols = _do_search(
                        client,
                        origin=req.origin,
                        destination=req.destination,
                        depart=depart,
                        ret=ret,
                        cabin=cabin,
                        max_stops=req.maxStops,
                        adults=req.adults,
                        currency=req.currency,
                        sales_city=req.salesCity,
                        page_size=1,
                    )
                except Exception:  # noqa: BLE001
                    return None
                if not sols:
                    return None
                best = sols[0]
                pv = best.get("price_value")
                if not pv or pv <= 0:
                    return None
                carriers = best.get("carriers") or []
                return {
                    "date": depart,
                    "price": float(pv),
                    "currency": req.currency or _currency_of(best.get("price")),
                    "carrier": carriers[0] if carriers else None,
                }

            with ThreadPoolExecutor(max_workers=max(1, CAL_WORKERS)) as ex:
                rows = [r for r in ex.map(one, dates) if r is not None]
    except Exception as exc:  # noqa: BLE001
        return {"days": [], "error": str(exc)[:300]}

    return {"days": rows}


# --- calendario NATIVO de ITA (mes x noches en 1 llamada) ------------------

def _split_codes(codes: str) -> list[str]:
    return [c.strip().upper() for c in codes.split(",") if c.strip()]


def _parse_price(display: Any) -> tuple[float | None, str | None]:
    """'USD838.00' -> (838.0, 'USD'). Tolera separadores de miles y basura."""
    s = str(display or "").strip()
    if not s:
        return None, None
    cur = _currency_of(s)
    num = re.sub(r"[^0-9.]", "", s.split(cur, 1)[1] if cur and cur in s else s)
    try:
        return (float(num) if num else None), cur
    except ValueError:
        return None, cur


def _build_calendar_body(
    req: CalendarNativeRequest, cabin: str
) -> dict[str, Any]:
    inputs: dict[str, Any] = {
        "slices": [
            {
                "origins": _split_codes(req.origin),
                "destinations": _split_codes(req.destination),
                "filter": {"warnings": {"values": []}},
                "selected": False,
            },
            {
                "origins": _split_codes(req.destination),
                "destinations": _split_codes(req.origin),
                "filter": {"warnings": {"values": []}},
                "selected": False,
            },
        ],
        "startDate": req.startDate,
        "endDate": req.endDate,
        "layover": {"min": max(1, req.nightsMin), "max": max(req.nightsMin, req.nightsMax)},
        "pax": build_pax_count(
            adults=max(1, req.adults),
            children=max(0, req.children),
            infants_seat=max(0, req.infantsInSeat),
            infants_lap=max(0, req.infantsOnLap),
        ).to_payload(),
        "page": {"size": 25},
        "cabin": cabin,
        "sorts": "default",
        "sliceIndex": 0,
        "changeOfAirport": True,
        "checkAvailability": True,
        "firstDayOfWeek": "SUNDAY",
        "internalUser": False,
    }
    if req.maxStops is not None:
        inputs["maxLegsRelativeToMin"] = req.maxStops
    if req.currency:
        inputs["currency"] = req.currency
    if req.salesCity:
        inputs["salesCity"] = req.salesCity
    return {
        "name": "calendar",
        "summarizerSet": "calendarRoundTrip",
        "summarizers": [
            "calendar",
            "overnightFlightsCalendar",
            "itineraryStopCountList",
            "itineraryCarrierList",
            "currencyNotice",
        ],
        "inputs": inputs,
    }


def _parse_calendar(resp: dict[str, Any], fallback_currency: str) -> list[dict[str, Any]]:
    """Aplana calendar.months[].weeks[].days[].tripDuration.options[] a filas
    (departureDate, nights, price, currency, overnight). Usa la fecha de salida
    REAL del itinerario (slices[0].departure) como departureDate — robusto ante
    los dias de meses adyacentes que trae la grilla."""
    rows: list[dict[str, Any]] = []
    cal = resp.get("calendar") or {}
    for month in cal.get("months") or []:
        for week in month.get("weeks") or []:
            for day in week.get("days") or []:
                td = day.get("tripDuration") or {}
                for opt in td.get("options") or []:
                    price, cur = _parse_price(opt.get("minPrice"))
                    if price is None or price <= 0:
                        continue
                    sol = opt.get("solution") or {}
                    slices = sol.get("slices") or []
                    dep = str((slices[0] or {}).get("departure", "")) if slices else ""
                    dep_date = dep[:10] if dep else ""
                    if not dep_date:
                        continue
                    overnight = bool(((sol.get("ext") or {}).get("warnings") or {}).get("overnight"))
                    rows.append(
                        {
                            "departureDate": dep_date,
                            "nights": opt.get("tripLength"),
                            "price": price,
                            "currency": cur or fallback_currency,
                            "overnight": overnight,
                        }
                    )
    return rows


def _date_chunks(start: str, end: str, size: int) -> list[tuple[str, str]]:
    """Parte [start..end] (inclusive) en tramos de `size` días."""
    d0 = dt.date.fromisoformat(start[:10])
    d1 = dt.date.fromisoformat(end[:10])
    if d1 < d0:
        return []
    out: list[tuple[str, str]] = []
    cur = d0
    while cur <= d1:
        last = min(d1, cur + dt.timedelta(days=size - 1))
        out.append((cur.isoformat(), last.isoformat()))
        cur = last + dt.timedelta(days=1)
    return out


def _seat_pax(req: CalendarNativeRequest) -> int:
    """Pasajeros que ocupan asiento (los infantes en brazos no multiplican)."""
    return max(1, req.adults) + max(0, req.children) + max(0, req.infantsInSeat)


def _calendar_chunk(req: CalendarNativeRequest, cabin: str, start: str, end: str) -> list[dict[str, Any]]:
    """Una llamada al calendario de ITA para un tramo. Lanza si ITA devuelve error."""
    body = _build_calendar_body(req.model_copy(update={"startDate": start, "endDate": end}), cabin)
    with MatrixClient(timeout=120.0) as client:
        resp = client._post_batch(body, "/v1/search")
    if isinstance(resp, dict) and resp.get("error"):
        msg = resp["error"].get("message") if isinstance(resp["error"], dict) else resp["error"]
        raise RuntimeError(str(msg)[:300])
    return _parse_calendar(resp, req.currency or "USD")


@app.post("/calendar-native")
def calendar_native(req: CalendarNativeRequest) -> dict[str, Any]:
    """Calendario NATIVO de ITA: mes x rango-de-noches.

    La ventana se parte en tramos cortos que corren en paralelo (ver
    CAL_NATIVE_CHUNK_DAYS): un tramo que falla no anula a los demás.

    `price` es el TOTAL del grupo: ITA informa `minPrice` POR PASAJERO, así que se
    multiplica por los pasajeros con asiento (`pricePerPassenger` conserva el dato
    crudo). Es una estimación: la tarifa de niño puede diferir de la de adulto.
    """
    cabin = _normalize_cabin(CABIN_MAP.get(req.cabinClass, "COACH"))
    try:
        chunks = _date_chunks(req.startDate, req.endDate, CAL_NATIVE_CHUNK_DAYS)
    except ValueError as exc:
        return {"rows": [], "error": f"fecha invalida: {exc}"[:300]}
    if not chunks:
        return {"rows": [], "count": 0, "chunks": 0, "failedChunks": 0}

    def one(rng: tuple[str, str]) -> tuple[list[dict[str, Any]] | None, str | None]:
        try:
            return _calendar_chunk(req, cabin, rng[0], rng[1]), None
        except Exception as exc:  # noqa: BLE001
            return None, str(exc)[:300]

    with ThreadPoolExecutor(max_workers=max(1, min(CAL_WORKERS, len(chunks)))) as ex:
        results = list(ex.map(one, chunks))

    errors = [e for _, e in results if e]
    seats = _seat_pax(req)
    # Mejor precio por celda (los tramos no se pisan, pero ITA puede repetir fechas
    # de meses adyacentes).
    best: dict[tuple[str, Any], dict[str, Any]] = {}
    for rows, _ in results:
        for r in rows or []:
            if not (req.startDate[:10] <= r["departureDate"] <= req.endDate[:10]):
                continue
            key = (r["departureDate"], r["nights"])
            if key not in best or r["price"] < best[key]["price"]:
                best[key] = r
    rows_out = []
    for r in sorted(best.values(), key=lambda x: (x["departureDate"], x["nights"] or 0)):
        per_pax = r["price"]
        rows_out.append({**r, "price": round(per_pax * seats, 2), "pricePerPassenger": per_pax})

    out: dict[str, Any] = {
        "rows": rows_out,
        "count": len(rows_out),
        "chunks": len(chunks),
        "failedChunks": len(errors),
        "seats": seats,
    }
    # Solo es un error del calendario si no quedó NADA; si fue parcial, se informa.
    if errors and not rows_out:
        out["error"] = errors[0]
    elif errors:
        out["partialError"] = errors[0]
    return out


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("ITAMX_SIDECAR_PORT", "8790"))
    uvicorn.run(app, host="127.0.0.1", port=port)
