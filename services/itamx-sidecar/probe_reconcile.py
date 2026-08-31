"""Reconcilia fechas puntuales: busqueda REAL (specificDatesSlice) para 7 y 8
noches, con la config exacta de la web, vs el numero de la grilla web.
Toma el MIN entre 7 y 8 noches (la web muestra 'Duration 7-8')."""
from __future__ import annotations
import datetime as dt
from itamx.client import MatrixClient, Slice, PaxCount
from itamx.core import sorted_solutions, serialize_solution

WEB = {"2026-11-10": 622, "2026-11-13": 648, "2026-11-15": 622,
       "2026-11-20": 661, "2026-11-24": 679}


def real_search(c, dep, nights, max_legs, change_airport):
    ret = (dt.date.fromisoformat(dep) + dt.timedelta(days=nights)).isoformat()
    slices = [Slice(origin="EZE", destination="MIA", date=dep),
              Slice(origin="MIA", destination="EZE", date=ret)]
    raw = c.search(slices=slices, pax=PaxCount(adults=1), cabin="COACH",
                   max_stops=max_legs, page_size=10, currency="USD",
                   sales_city="NYC", sorts="default",
                   change_of_airport=change_airport, cache_ttl=0)
    if isinstance(raw, dict) and raw.get("error"):
        return None
    _, sols = sorted_solutions(raw, sort="price")
    if not sols:
        return None
    return serialize_solution(sols[0]).get("price_value")


def main():
    print(f"{'FECHA':<12} {'WEB':>5} {'real7':>7} {'real8':>7} {'MIN':>7} {'delta':>7}")
    print("-" * 50)
    with MatrixClient(timeout=120.0) as c:
        for dep in sorted(WEB):
            w = WEB[dep]
            r7 = real_search(c, dep, 7, 1, True)
            r8 = real_search(c, dep, 8, 1, True)
            vals = [x for x in (r7, r8) if x]
            mn = min(vals) if vals else None
            d = f"{mn-w:+.0f}" if mn else "—"
            f7 = f"{r7:,.0f}" if r7 else "—"
            f8 = f"{r8:,.0f}" if r8 else "—"
            fm = f"{mn:,.0f}" if mn else "—"
            print(f"{dep:<12} {w:>5} {f7:>7} {f8:>7} {fm:>7} {d:>7}")


if __name__ == "__main__":
    main()
