"""Resolución y caché persistente de destinos de OLA (ciudad/IATA -> Code numérico)."""

from __future__ import annotations

import asyncio
import json
import re
import unicodedata
from pathlib import Path
from typing import Any

from client import OlaClient

# Pistas de ciudad para aeropuertos frecuentes cuando un código IATA es de aeropuerto
# y el autocomplete de OLA agrupa por código metropolitano (ej. EZE/AEP -> BUE).
_IATA_METRO_FALLBACKS: dict[str, tuple[str, ...]] = {
    "EZE": ("EZE", "BUE", "Buenos Aires"),
    "AEP": ("AEP", "BUE", "Buenos Aires"),
    "BUE": ("BUE", "Buenos Aires"),
    "GRU": ("GRU", "SAO", "San Pablo"),
    "CGH": ("CGH", "SAO", "San Pablo"),
    "GIG": ("GIG", "RIO", "Rio de Janeiro"),
    "SDU": ("SDU", "RIO", "Rio de Janeiro"),
    "JFK": ("JFK", "NYC", "Nueva York"),
    "LGA": ("LGA", "NYC", "Nueva York"),
    "EWR": ("EWR", "NYC", "Nueva York"),
    "FCO": ("FCO", "ROM", "Roma"),
    "CDG": ("CDG", "PAR", "Paris"),
    "ORY": ("ORY", "PAR", "Paris"),
    "LHR": ("LHR", "LON", "Londres"),
    "LGW": ("LGW", "LON", "Londres"),
    "NRT": ("NRT", "TYO", "Tokio"),
    "HND": ("HND", "TYO", "Tokio"),
}

_ISO2_COUNTRY_HINTS_ES: dict[str, tuple[str, ...]] = {
    "AR": ("argentina",),
    "US": ("estados unidos", "united states", "ee.uu", "usa"),
    "BR": ("brasil", "brazil"),
    "MX": ("mexico",),
    "DO": ("republica dominicana", "dominicana"),
    "ES": ("espana", "spain"),
    "IT": ("italia", "italy"),
    "FR": ("francia", "france"),
    "GB": ("reino unido", "inglaterra", "united kingdom"),
    "CL": ("chile",),
    "CO": ("colombia",),
    "PE": ("peru",),
    "UY": ("uruguay",),
    "CU": ("cuba",),
    "PA": ("panama",),
    "AW": ("aruba",),
    "CW": ("curazao", "curacao"),
}


def _norm(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    ascii_only = "".join(c for c in nfkd if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", ascii_only).strip().lower()


def _strip_html(raw: str) -> str:
    return re.sub(r"<[^>]+>", "", raw or "").strip()


def _flatten_groups(payload: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    rows: list[tuple[str, dict[str, Any]]] = []
    if isinstance(payload.get("items"), list):
        for it in payload["items"]:
            if isinstance(it, dict):
                rows.append(("items", it))
    for grp in payload.get("groups") or []:
        if isinstance(grp, dict) and isinstance(grp.get("Items"), list):
            gname = str(grp.get("Name") or "")
            for it in grp["Items"]:
                if isinstance(it, dict):
                    rows.append((gname, it))
    return rows


class DestinationResolver:
    """Traduce códigos IATA y nombres de ciudades a `Code` de OLA con caché en disco."""

    def __init__(self, client: OlaClient, cache_dir: Path) -> None:
        self.client = client
        self.cache_file = cache_dir / "destinations.json"
        self._lock = asyncio.Lock()
        self._data: dict[str, dict[str, Any]] = self._load()

    def _load(self) -> dict[str, dict[str, Any]]:
        if not self.cache_file.exists():
            return {}
        try:
            obj = json.loads(self.cache_file.read_text(encoding="utf-8"))
            return obj if isinstance(obj, dict) else {}
        except Exception:
            return {}

    def _save(self) -> None:
        try:
            self.cache_file.parent.mkdir(parents=True, exist_ok=True)
            self.cache_file.write_text(
                json.dumps(self._data, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception:
            pass

    async def resolve_flight_iata(self, iata_or_query: str) -> dict[str, Any] | None:
        key = f"aereos:{_norm(iata_or_query)}"
        if key in self._data:
            return self._data[key]

        async with self._lock:
            if key in self._data:
                return self._data[key]

            upper = iata_or_query.strip().upper()
            queries = list(_IATA_METRO_FALLBACKS.get(upper, (upper,)))

            best: dict[str, Any] | None = None
            for q in queries:
                payload = await self.client.search_destinations("aereos", q)
                rows = _flatten_groups(payload)
                if not rows:
                    continue

                # 1) Match exacto por tag [IATA] priorizando grupo "Destinos" sobre "Aeropuertos"
                target_tags = [f"[{upper}]"]
                if q != upper and len(q) == 3:
                    target_tags.append(f"[{q.upper()}]")

                for tag in target_tags:
                    # Primero buscar en Destinos
                    for gname, it in rows:
                        lbl = _strip_html(str(it.get("Label") or ""))
                        if tag in lbl.upper() and _norm(gname) == "destinos":
                            best = {
                                "code": int(it["Code"]),
                                "text": str(it.get("Text") or lbl),
                                "group": gname,
                            }
                            break
                    if best:
                        break
                    # Si no está en Destinos, aceptar Aeropuertos
                    for gname, it in rows:
                        lbl = _strip_html(str(it.get("Label") or ""))
                        if tag in lbl.upper():
                            best = {
                                "code": int(it["Code"]),
                                "text": str(it.get("Text") or lbl),
                                "group": gname,
                            }
                            break
                    if best:
                        break

                if best:
                    break

                # Fallback al primer resultado si el usuario pasó nombre de ciudad
                if len(upper) > 3 and "Code" in rows[0][1]:
                    gname, it = rows[0]
                    best = {
                        "code": int(it["Code"]),
                        "text": str(it.get("Text") or _strip_html(str(it.get("Label") or ""))),
                        "group": gname,
                    }
                    break

            if best:
                self._data[key] = best
                self._save()
            return best

    async def resolve_hotel_city(
        self, city: str, country_code: str | None = None
    ) -> dict[str, Any] | None:
        cc = (country_code or "").strip().upper()
        key = f"hoteles:{_norm(city)}:{cc}"
        if key in self._data:
            return self._data[key]

        async with self._lock:
            if key in self._data:
                return self._data[key]

            payload = await self.client.search_destinations("hoteles", city.strip())
            rows = _flatten_groups(payload)
            if not rows:
                return None

            norm_city = _norm(city)
            country_hints = _ISO2_COUNTRY_HINTS_ES.get(cc, ())

            scored: list[tuple[int, str, dict[str, Any]]] = []
            for idx, (gname, it) in enumerate(rows):
                if "Code" not in it:
                    continue
                txt = _norm(str(it.get("Text") or _strip_html(str(it.get("Label") or ""))))
                score = 0
                if _norm(gname) == "ciudades":
                    score += 40
                city_part = txt.split("•", 1)[0].strip()
                if city_part == norm_city:
                    score += 50
                elif city_part.startswith(norm_city):
                    score += 25
                if country_hints and any(h in txt for h in country_hints):
                    score += 60
                scored.append((score - idx, gname, it))

            if not scored:
                return None

            scored.sort(key=lambda r: r[0], reverse=True)
            _, best_group, best_it = scored[0]
            result = {
                "code": int(best_it["Code"]),
                "text": str(
                    best_it.get("Text")
                    or _strip_html(str(best_it.get("Label") or ""))
                ),
                "group": best_group,
            }
            self._data[key] = result
            self._save()
            return result
