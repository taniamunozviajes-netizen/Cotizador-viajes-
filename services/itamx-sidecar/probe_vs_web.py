"""Test vs ITA Matrix WEB: replica EXACTA de la config de las capturas y compara
el minPrice del calendario nativo (nuestro /calendar-native) contra los numeros
que muestra la grilla web.

Config de la captura:
  EZE->MIA, Start 2026-11-10, Duration 7-8 noches, Adults 1,
  Cabin 'Cheapest available' (=COACH), Currency USD, Sales City New York,
  Stops: No limit + Extra stops: Up to 1 extra stop (=maxLegsRelativeToMin 1),
  Allow airport changes (changeOfAirport True), Only available seats (checkAvailability True).
"""
from __future__ import annotations
import re
import datetime as dt
from itamx.client import MatrixClient

# Numeros leidos de la captura de la web (grilla de salida, minPrice US$).
WEB = {
    "2026-11-10": 622, "2026-11-11": 622, "2026-11-12": 758, "2026-11-13": 648,
    "2026-11-14": 622, "2026-11-15": 622, "2026-11-16": 635, "2026-11-17": 635,
    "2026-11-18": 635, "2026-11-19": 661, "2026-11-20": 661, "2026-11-21": 661,
    "2026-11-22": 679, "2026-11-23": 692, "2026-11-24": 679, "2026-11-25": 684,
    "2026-11-26": 724, "2026-11-27": 704, "2026-11-28": 719, "2026-11-29": 803,
    "2026-11-30": 719,
    "2026-12-01": 755, "2026-12-02": 775, "2026-12-03": 789, "2026-12-04": 794,
    "2026-12-05": 825, "2026-12-06": 789, "2026-12-07": 789, "2026-12-08": 789,
    "2026-12-09": 861, "2026-12-10": 861,
}


def build(nights_min, nights_max, sales, cur, max_legs):
    inputs = {
        "slices": [
            {"origins": ["EZE"], "destinations": ["MIA"], "filter": {"warnings": {"values": []}}, "selected": False},
            {"origins": ["MIA"], "destinations": ["EZE"], "filter": {"warnings": {"values": []}}, "selected": False},
        ],
        "startDate": "2026-11-10", "endDate": "2026-12-13",
        "layover": {"min": nights_min, "max": nights_max},
        "pax": {"adults": 1}, "page": {"size": 25},
        "cabin": "COACH", "sorts": "default", "sliceIndex": 0,
        "maxLegsRelativeToMin": max_legs, "changeOfAirport": True,
        "checkAvailability": True, "firstDayOfWeek": "SUNDAY", "internalUser": False,
        "currency": cur,
    }
    if sales:
        inputs["salesCity"] = sales
    return {"name": "calendar", "summarizerSet": "calendarRoundTrip",
            "summarizers": ["calendar", "overnightFlightsCalendar", "itineraryStopCountList", "itineraryCarrierList", "currencyNotice"],
            "inputs": inputs}


def parse(resp):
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
    with MatrixClient(timeout=120.0) as c:
        resp = c._post_batch(build(7, 8, "NYC", "USD", 1), "/v1/search")
    ours = parse(resp)
    print(f"solutionCount={resp.get('solutionCount')}  fechas_devueltas={len(ours)}\n")
    print(f"{'FECHA':<12} {'WEB':>7} {'NUESTRO':>9} {'DELTA':>8} {'%':>7}")
    print("-" * 48)
    deltas = []
    for d in sorted(WEB):
        w = WEB[d]
        o = ours.get(d)
        if o is None:
            print(f"{d:<12} {w:>7} {'—':>9} {'(sin dato)':>8}")
            continue
        dl = o - w
        pct = dl / w * 100
        deltas.append(pct)
        flag = "  <==" if abs(pct) > 3 else ""
        print(f"{d:<12} {w:>7} {o:>9,.0f} {dl:>+8.0f} {pct:>+6.1f}%{flag}")
    if deltas:
        import statistics
        print("-" * 48)
        print(f"delta medio: {statistics.mean(deltas):+.1f}%   |  max abs: {max(abs(x) for x in deltas):.1f}%   |  exactos(<1%): {sum(1 for x in deltas if abs(x)<1)}/{len(deltas)}")


if __name__ == "__main__":
    main()
