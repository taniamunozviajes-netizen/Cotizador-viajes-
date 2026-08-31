"""Diagnóstico de la 'gran diferencia' de precios ITA Matrix.

Para UN itinerario round-trip fijo (EZE->MIA, salida DEP, N noches), obtiene el
precio por DOS caminos distintos y los compara:

  A) CALENDARIO NATIVO  -> summarizer 'calendar', body igual al de /calendar-native.
     Lee 'minPrice' de la celda (departureDate == DEP, tripLength == N).
  B) BUSQUEDA REAL      -> summarizer 'specificDatesSlice' (lo que usa /search),
     tarifa priceada + availability. Lee displayTotal de la solucion mas barata.

Corre B con maxLegsRelativeToMin=1 (nuestro default) y con =3 (mas permisivo,
mas parecido a dejar 'stops' libre en la web) para ver cuanto mueve.

Uso:  python probe_calendar_vs_search.py DEP NIGHTS [salesCity] [currency]
Ej.:  python probe_calendar_vs_search.py 2026-11-13 7 NYC USD
"""
from __future__ import annotations
import re
import sys
import datetime as dt
from itamx.client import MatrixClient, build_search_body, Slice, PaxCount
from itamx.core import sorted_solutions, serialize_solution


def parse_price(s):
    s = str(s or "")
    m = re.search(r"([A-Z]{3})?\s*([0-9][0-9,]*\.?[0-9]*)", s)
    if not m:
        return None
    return float(m.group(2).replace(",", ""))


def calendar_body(origin, dest, start, end, nights, cabin, sales, cur, max_legs):
    inputs = {
        "slices": [
            {"origins": [origin], "destinations": [dest], "filter": {"warnings": {"values": []}}, "selected": False},
            {"origins": [dest], "destinations": [origin], "filter": {"warnings": {"values": []}}, "selected": False},
        ],
        "startDate": start, "endDate": end,
        "layover": {"min": nights, "max": nights},
        "pax": {"adults": 1}, "page": {"size": 25},
        "cabin": cabin, "sorts": "default", "sliceIndex": 0,
        "maxLegsRelativeToMin": max_legs, "changeOfAirport": True,
        "checkAvailability": True, "firstDayOfWeek": "SUNDAY", "internalUser": False,
    }
    if cur:
        inputs["currency"] = cur
    if sales:
        inputs["salesCity"] = sales
    return {"name": "calendar", "summarizerSet": "calendarRoundTrip",
            "summarizers": ["calendar", "overnightFlightsCalendar", "itineraryStopCountList", "itineraryCarrierList", "currencyNotice"],
            "inputs": inputs}


def calendar_price(client, origin, dest, dep, nights, cabin, sales, cur, max_legs):
    # ventana chica alrededor de DEP para acotar
    start = dep
    end = (dt.date.fromisoformat(dep) + dt.timedelta(days=3)).isoformat()
    body = calendar_body(origin, dest, start, end, nights, cabin, sales, cur, max_legs)
    resp = client._post_batch(body, "/v1/search")
    best = None
    for month in (resp.get("calendar") or {}).get("months") or []:
        for week in month.get("weeks") or []:
            for day in week.get("days") or []:
                for opt in (day.get("tripDuration") or {}).get("options") or []:
                    sol = opt.get("solution") or {}
                    sl = sol.get("slices") or []
                    d = str((sl[0] or {}).get("departure", ""))[:10] if sl else ""
                    if d != dep:
                        continue
                    if opt.get("tripLength") not in (nights, None):
                        continue
                    p = parse_price(opt.get("minPrice"))
                    if p and (best is None or p < best):
                        best = p
    return best


def search_price(client, origin, dest, dep, ret, cabin, sales, cur, max_legs):
    slices = [Slice(origin=origin, destination=dest, date=dep),
              Slice(origin=dest, destination=origin, date=ret)]
    raw = client.search(slices=slices, pax=PaxCount(adults=1), cabin=cabin,
                        max_stops=max_legs, page_size=5, currency=cur,
                        sales_city=sales, sorts="default", cache_ttl=0)
    if isinstance(raw, dict) and raw.get("error"):
        return None, str(raw["error"])
    _, sols = sorted_solutions(raw, sort="price")
    if not sols:
        return None, "sin soluciones"
    s = serialize_solution(sols[0])
    return s.get("price_value"), s.get("price")


def main():
    dep = sys.argv[1] if len(sys.argv) > 1 else "2026-11-13"
    nights = int(sys.argv[2]) if len(sys.argv) > 2 else 7
    sales = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
    cur = sys.argv[4] if len(sys.argv) > 4 else "USD"
    origin, dest, cabin = "EZE", "MIA", "COACH"
    ret = (dt.date.fromisoformat(dep) + dt.timedelta(days=nights)).isoformat()

    print(f"Itinerario: {origin}->{dest} salida {dep}  regreso {ret}  ({nights} noches)")
    print(f"POS salesCity={sales}  currency={cur}\n")

    with MatrixClient(timeout=120.0) as c:
        cal1 = calendar_price(c, origin, dest, dep, nights, cabin, sales, cur, 1)
        print(f"A) CALENDARIO NATIVO (minPrice, maxLegs=1) : {cal1}")

        s1, disp1 = search_price(c, origin, dest, dep, ret, cabin, sales, cur, 1)
        print(f"B) BUSQUEDA REAL  (displayTotal, maxLegs=1): {s1}   [{disp1}]")

        s3, disp3 = search_price(c, origin, dest, dep, ret, cabin, sales, cur, 3)
        print(f"C) BUSQUEDA REAL  (displayTotal, maxLegs=3): {s3}   [{disp3}]")

    print()
    if cal1 and s1:
        diff = s1 - cal1
        print(f"Delta B-A (real vs calendario): {diff:+.2f}  ({diff/cal1*100:+.1f}%)")
    if s1 and s3 and s3 != s1:
        print(f"Delta C-B (maxLegs 3 vs 1): {s3 - s1:+.2f}  -> aflojar escalas mueve el precio")


if __name__ == "__main__":
    main()
