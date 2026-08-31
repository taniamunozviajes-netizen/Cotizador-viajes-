"""Vuelca la estructura cruda del calendario nativo para una celda temprana
(Nov 10-15) y ver DONDE vive el minPrice que muestra la web (ej. 622)."""
from __future__ import annotations
import json
from itamx.client import MatrixClient


def build():
    inputs = {
        "slices": [
            {"origins": ["EZE"], "destinations": ["MIA"], "filter": {"warnings": {"values": []}}, "selected": False},
            {"origins": ["MIA"], "destinations": ["EZE"], "filter": {"warnings": {"values": []}}, "selected": False},
        ],
        "startDate": "2026-11-10", "endDate": "2026-12-13",
        "layover": {"min": 7, "max": 8},
        "pax": {"adults": 1}, "page": {"size": 25},
        "cabin": "COACH", "sorts": "default", "sliceIndex": 0,
        "maxLegsRelativeToMin": 1, "changeOfAirport": True,
        "checkAvailability": True, "firstDayOfWeek": "SUNDAY", "internalUser": False,
        "currency": "USD", "salesCity": "NYC",
    }
    return {"name": "calendar", "summarizerSet": "calendarRoundTrip",
            "summarizers": ["calendar", "overnightFlightsCalendar", "itineraryStopCountList", "itineraryCarrierList", "currencyNotice"],
            "inputs": inputs}


def main():
    with MatrixClient(timeout=120.0) as c:
        resp = c._post_batch(build(), "/v1/search")

    print("TOP-LEVEL KEYS:", list(resp.keys()))
    cal = resp.get("calendar") or {}
    print("CALENDAR KEYS:", list(cal.keys()))

    shown = 0
    for month in cal.get("months") or []:
        print("\nMONTH KEYS:", list(month.keys()), "| label:", month.get("label") or month.get("name"))
        for week in month.get("weeks") or []:
            for day in week.get("days") or []:
                # imprime las primeras 4 celdas que tengan algo
                td = day.get("tripDuration") or {}
                opts = td.get("options") or []
                day_keys = {k: day[k] for k in day if k not in ("tripDuration",)}
                if not opts and not day.get("date"):
                    continue
                if shown < 4:
                    print("\n--- DAY ---")
                    print("  day (sin tripDuration):", json.dumps(day_keys, ensure_ascii=False)[:400])
                    print("  tripDuration keys:", list(td.keys()))
                    print("  #options:", len(opts))
                    for i, opt in enumerate(opts[:3]):
                        ok = {k: opt[k] for k in opt if k != "solution"}
                        print(f"    opt[{i}] (sin solution):", json.dumps(ok, ensure_ascii=False)[:300])
                        sol = opt.get("solution") or {}
                        print(f"    opt[{i}] tiene solution?:", bool(sol), "| solution keys:", list(sol.keys())[:12])
                    shown += 1
        if shown >= 4:
            break


if __name__ == "__main__":
    main()
