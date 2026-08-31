"""Prueba: efecto de page.size / maxLegs en la cobertura y precio del calendario
nativo de ITA. Compara con la web (EZE->MIA, 13-nov, duracion 7)."""
from __future__ import annotations
import json, sys, datetime
from itamx.client import MatrixClient


def build(page_size: int, max_legs: int, sales_city: str | None, nights: int):
    inputs = {
        "slices": [
            {"origins": ["EZE"], "destinations": ["MIA"], "filter": {"warnings": {"values": []}}, "selected": False},
            {"origins": ["MIA"], "destinations": ["EZE"], "filter": {"warnings": {"values": []}}, "selected": False},
        ],
        "startDate": "2026-11-13", "endDate": "2026-12-13",
        "layover": {"min": nights, "max": nights},
        "pax": {"adults": 1}, "page": {"size": page_size},
        "cabin": "COACH", "sorts": "default", "sliceIndex": 0,
        "maxLegsRelativeToMin": max_legs, "changeOfAirport": True,
        "checkAvailability": True, "firstDayOfWeek": "SUNDAY", "internalUser": False,
        "currency": "USD",
    }
    if sales_city:
        inputs["salesCity"] = sales_city
    return {"name": "calendar", "summarizerSet": "calendarRoundTrip",
            "summarizers": ["calendar", "overnightFlightsCalendar", "itineraryStopCountList", "itineraryCarrierList", "currencyNotice"],
            "inputs": inputs}


def parse(resp):
    import re
    rows = {}
    for month in (resp.get("calendar") or {}).get("months") or []:
        for week in month.get("weeks") or []:
            for day in week.get("days") or []:
                for opt in (day.get("tripDuration") or {}).get("options") or []:
                    mp = str(opt.get("minPrice") or "")
                    m = re.search(r"([0-9][0-9,]*\.?[0-9]*)", mp.replace("USD", ""))
                    if not m:
                        continue
                    price = float(m.group(1).replace(",", ""))
                    sol = opt.get("solution") or {}
                    sl = sol.get("slices") or []
                    dep = str((sl[0] or {}).get("departure", ""))[:10] if sl else ""
                    if not dep or price <= 0:
                        continue
                    if dep not in rows or price < rows[dep]:
                        rows[dep] = price
    return rows


def main():
    page_size = int(sys.argv[1]) if len(sys.argv) > 1 else 25
    max_legs = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    sales = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
    nights = int(sys.argv[4]) if len(sys.argv) > 4 else 7
    body = build(page_size, max_legs, sales, nights)
    with MatrixClient(timeout=120.0) as c:
        resp = c._post_batch(body, "/v1/search")
    rows = parse(resp)
    print(f"page_size={page_size} max_legs={max_legs} salesCity={sales} nights={nights} "
          f"solutionCount={resp.get('solutionCount')} -> fechas={len(rows)}")
    dias = ["lun", "mar", "mie", "jue", "vie", "sab", "dom"]
    mn = (1e9, None)
    for date in sorted(rows):
        y, m, dd = map(int, date.split("-"))
        wd = dias[datetime.date(y, m, dd).weekday()]
        p = rows[date]
        if p < mn[0]:
            mn = (p, date)
        print(f"  {wd} {date}  {p:>8,.0f}")
    print(f"MIN: ${mn[0]:,.0f} ({mn[1]})")


if __name__ == "__main__":
    main()
