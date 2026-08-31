"""Prueba anclaje de ventana / duracion / availability para destrabar las fechas
baratas tempranas (Nov 10-23) que la web SI muestra."""
from __future__ import annotations
import re
from itamx.client import MatrixClient
from probe_vs_web import WEB


def build(start, end, lmin, lmax, check_avail, change_airport, max_legs=1):
    inputs = {
        "slices": [
            {"origins": ["EZE"], "destinations": ["MIA"], "filter": {"warnings": {"values": []}}, "selected": False},
            {"origins": ["MIA"], "destinations": ["EZE"], "filter": {"warnings": {"values": []}}, "selected": False},
        ],
        "startDate": start, "endDate": end,
        "layover": {"min": lmin, "max": lmax},
        "pax": {"adults": 1}, "page": {"size": 200},
        "cabin": "COACH", "sorts": "default", "sliceIndex": 0,
        "maxLegsRelativeToMin": max_legs, "changeOfAirport": change_airport,
        "checkAvailability": check_avail, "firstDayOfWeek": "SUNDAY", "internalUser": False,
        "currency": "USD", "salesCity": "NYC",
    }
    return {"name": "calendar", "summarizerSet": "calendarRoundTrip",
            "summarizers": ["calendar", "overnightFlightsCalendar", "itineraryStopCountList", "itineraryCarrierList", "currencyNotice"],
            "inputs": inputs}


def parse_daymin(resp):
    rows = {}
    for month in (resp.get("calendar") or {}).get("months") or []:
        mm, yy = month.get("month"), month.get("year")
        for week in month.get("weeks") or []:
            for day in week.get("days") or []:
                dp = str(day.get("minPrice") or "")
                m = re.search(r"([0-9][0-9,]*\.?[0-9]*)", dp.replace("USD", ""))
                if not m:
                    continue
                price = float(m.group(1).replace(",", ""))
                if price > 0:
                    rows[f"{yy}-{mm:02d}-{int(day.get('date')):02d}"] = price
    return rows


def run(tag, body):
    with MatrixClient(timeout=180.0) as c:
        resp = c._post_batch(body, "/v1/search")
    ours = parse_daymin(resp)
    ds = sorted(ours)
    first = ds[0] if ds else "—"
    last = ds[-1] if ds else "—"
    # muestra el precio nuestro vs web para 4 fechas tempranas clave
    keys = ["2026-11-10", "2026-11-13", "2026-11-15", "2026-11-20"]
    detail = "  ".join(f"{k[5:]}:{ours.get(k,'-')}/{WEB.get(k,'-')}" for k in keys)
    print(f"{tag:<34} solC={resp.get('solutionCount'):>4} nfechas={len(ds):>2} rango={first}..{last}")
    print(f"    (nuestro/web)  {detail}")


def main():
    print("Objetivo: que aparezcan Nov10-13-15-20 ~622-661 como la web\n")
    run("base (Nov10-Dec13, 7-8, avail=T)", build("2026-11-10", "2026-12-13", 7, 8, True, True))
    run("ventana corta Nov10-Nov30", build("2026-11-10", "2026-11-30", 7, 8, True, True))
    run("ventana Nov10-Dec10 (como web)", build("2026-11-10", "2026-12-10", 7, 8, True, True))
    run("checkAvailability=False", build("2026-11-10", "2026-12-13", 7, 8, False, True))
    run("duracion solo 7", build("2026-11-10", "2026-12-13", 7, 7, True, True))
    run("duracion solo 8", build("2026-11-10", "2026-12-13", 8, 8, True, True))
    run("changeOfAirport=False", build("2026-11-10", "2026-12-13", 7, 8, True, False))
    run("maxLegs=2", build("2026-11-10", "2026-12-13", 7, 8, True, True, max_legs=2))


if __name__ == "__main__":
    main()
