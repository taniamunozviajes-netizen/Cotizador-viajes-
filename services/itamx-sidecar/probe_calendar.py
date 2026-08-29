"""Probe: confirmar la forma de la RESPUESTA del summarizer `calendar` de ITA.

Manda el request del modo "calendar of lowest fares" (mes x noches) reusando el
multipart/batch de itamx, y vuelca la estructura del JSON para definir el parser.
Ver PLAN-ITA-CALENDAR-NATIVO.md §2/§3. Uso:
    .venv/Scripts/python.exe probe_calendar.py
"""

from __future__ import annotations

import json
import sys

from itamx.client import MatrixClient
from itamx.keyfetch import get_api_key


def build_calendar_body(
    *,
    origin: str,
    destination: str,
    start_date: str,
    end_date: str,
    nights_min: int,
    nights_max: int,
    adults: int = 1,
    cabin: str = "COACH",
    currency: str | None = None,
    sales_city: str | None = None,
) -> dict:
    inputs: dict = {
        "slices": [
            {
                "origins": [c.strip().upper() for c in origin.split(",") if c.strip()],
                "destinations": [c.strip().upper() for c in destination.split(",") if c.strip()],
                "filter": {"warnings": {"values": []}},
                "selected": False,
            },
            {
                "origins": [c.strip().upper() for c in destination.split(",") if c.strip()],
                "destinations": [c.strip().upper() for c in origin.split(",") if c.strip()],
                "filter": {"warnings": {"values": []}},
                "selected": False,
            },
        ],
        "startDate": start_date,
        "endDate": end_date,
        "layover": {"min": nights_min, "max": nights_max},
        "pax": {"adults": adults},
        "page": {"size": 25},
        "cabin": cabin,
        "sorts": "default",
        "sliceIndex": 0,
        "maxLegsRelativeToMin": 1,
        "changeOfAirport": True,
        "checkAvailability": True,
        "firstDayOfWeek": "SUNDAY",
        "internalUser": False,
    }
    if currency:
        inputs["currency"] = currency
    if sales_city:
        inputs["salesCity"] = sales_city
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


def summarize_shape(obj, depth=0, max_depth=4, max_items=3):
    """Imprime la estructura (claves/tipos) sin volcar todo el payload."""
    pad = "  " * depth
    if depth > max_depth:
        return f"{pad}...(cortado)"
    if isinstance(obj, dict):
        lines = []
        for k, v in list(obj.items())[:20]:
            head = f"{pad}{k}: {type(v).__name__}"
            if isinstance(v, (dict, list)):
                lines.append(head)
                lines.append(summarize_shape(v, depth + 1, max_depth, max_items))
            else:
                lines.append(f"{head} = {v!r}"[:200])
        return "\n".join(lines)
    if isinstance(obj, list):
        lines = [f"{pad}[list len={len(obj)}]"]
        for v in obj[:max_items]:
            lines.append(summarize_shape(v, depth + 1, max_depth, max_items))
        return "\n".join(lines)
    return f"{pad}{obj!r}"[:200]


def main() -> int:
    body = build_calendar_body(
        origin="EZE",
        destination="MIA,OPF",
        start_date="2026-10-13",
        end_date="2026-11-13",
        nights_min=7,
        nights_max=10,
        currency="USD",
        sales_city="NYC",
    )
    print("=== API KEY (prefijo) ===", get_api_key()[:12], "...", flush=True)
    print("=== REQUEST BODY ===", flush=True)
    print(json.dumps(body, indent=2)[:1500], flush=True)
    with MatrixClient(timeout=120.0) as client:
        resp = client._post_batch(body, "/v1/search")
    print("\n=== RESPONSE TOP-LEVEL KEYS ===", list(resp.keys()), flush=True)
    print("\n=== RESPONSE SHAPE ===", flush=True)
    print(summarize_shape(resp), flush=True)
    # Volcar el JSON completo a archivo para inspección detallada.
    with open("probe_calendar_response.json", "w", encoding="utf-8") as f:
        json.dump(resp, f, indent=2, ensure_ascii=False)
    print("\n=== JSON completo -> probe_calendar_response.json ===", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
