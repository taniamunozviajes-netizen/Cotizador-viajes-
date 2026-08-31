"""Barre page.size (y opcionalmente maxLegs) y mide cobertura + ajuste al web.
Uso: python probe_pagesweep.py"""
from __future__ import annotations
import re
import statistics
from itamx.client import MatrixClient
from probe_vs_web import WEB


def build(page_size, max_legs):
    inputs = {
        "slices": [
            {"origins": ["EZE"], "destinations": ["MIA"], "filter": {"warnings": {"values": []}}, "selected": False},
            {"origins": ["MIA"], "destinations": ["EZE"], "filter": {"warnings": {"values": []}}, "selected": False},
        ],
        "startDate": "2026-11-10", "endDate": "2026-12-13",
        "layover": {"min": 7, "max": 8},
        "pax": {"adults": 1}, "page": {"size": page_size},
        "cabin": "COACH", "sorts": "default", "sliceIndex": 0,
        "maxLegsRelativeToMin": max_legs, "changeOfAirport": True,
        "checkAvailability": True, "firstDayOfWeek": "SUNDAY", "internalUser": False,
        "currency": "USD", "salesCity": "NYC",
    }
    return {"name": "calendar", "summarizerSet": "calendarRoundTrip",
            "summarizers": ["calendar", "overnightFlightsCalendar", "itineraryStopCountList", "itineraryCarrierList", "currencyNotice"],
            "inputs": inputs}


def parse_daymin(resp):
    """Lee day.minPrice (lo que muestra la web), no la solucion adjunta."""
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
                if price <= 0:
                    continue
                d = f"{yy}-{mm:02d}-{int(day.get('date')):02d}"
                rows[d] = price
    return rows


def score(ours):
    deltas = []
    covered = 0
    for d, w in WEB.items():
        o = ours.get(d)
        if o is None:
            continue
        covered += 1
        deltas.append((o - w) / w * 100)
    exact = sum(1 for x in deltas if abs(x) < 1)
    mean = statistics.mean(deltas) if deltas else float("nan")
    mx = max((abs(x) for x in deltas), default=float("nan"))
    return covered, exact, mean, mx


def main():
    print(f"{'page':>5} {'maxLegs':>7} {'solCount':>9} {'cobertura':>10} {'exactos':>8} {'deltaMed':>9} {'maxAbs':>7}")
    for ps in (25, 100, 200, 400, 700, 1000):
        with MatrixClient(timeout=180.0) as c:
            resp = c._post_batch(build(ps, 1), "/v1/search")
        ours = parse_daymin(resp)
        cov, exact, mean, mx = score(ours)
        print(f"{ps:>5} {1:>7} {resp.get('solutionCount'):>9} {cov:>4}/{len(WEB):<5} {exact:>4}/{cov:<3} {mean:>+8.1f}% {mx:>6.1f}%")


if __name__ == "__main__":
    main()
