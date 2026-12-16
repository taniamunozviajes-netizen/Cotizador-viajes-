"""Prueba controlada en vivo F0.5 contra OLA Mayorista (solo lectura, 1 corrida).

Verifica:
1. Portada + handshake Socket.IO v4 (`ws:id` vivo).
2. Login automático en 2 pasos con TOTP (`services/ola-sidecar/.env`), sin imprimir secretos.
3. Autocomplete `inc-search` de hoteles y aéreos.
4. 1 búsqueda real de hotel (Miami, 2 adultos) y conteo de tarjetas HTML.
5. 1 búsqueda real de aéreo (BUE <-> MIA, 1 adulto, USD) + lazy chunks y conteo de tarjetas.
"""

from __future__ import annotations

import asyncio
import re
import time

from client import OlaClient, OlaConfig


def _extract_first_code(inc_payload: dict, prefer_iata: str | None = None) -> int | None:
    items: list[dict] = []
    if isinstance(inc_payload.get("items"), list):
        items.extend(inc_payload["items"])
    for g in inc_payload.get("groups") or []:
        if isinstance(g, dict) and isinstance(g.get("Items"), list):
            # Preferir grupo Destinos/Ciudades antes de Aeropuertos si hay ambos
            items.extend(g["Items"])
    if prefer_iata:
        tag = f"[{prefer_iata.upper()}]"
        for it in items:
            clean_lbl = re.sub(r"<[^>]+>", "", str(it.get("Label") or "")).strip()
            if tag in clean_lbl.upper():
                return int(it["Code"])
    return int(items[0]["Code"]) if items and "Code" in items[0] else None


async def main() -> None:
    cfg = OlaConfig.from_env()
    print(f"[F0.5] Base URL: {cfg.base_url} | WS URL: {cfg.ws_url}")
    print(
        f"[F0.5] Credenciales presentes: user={bool(cfg.username)}, "
        f"pass={bool(cfg.password)}, totp={bool(cfg.totp_secret)} "
        f"(digits={cfg.totp_digits}, period={cfg.totp_period}s, alg={cfg.totp_algorithm})"
    )

    client = OlaClient(cfg)
    try:
        t0 = time.perf_counter()
        await client.ensure_logged_in()
        t_login = time.perf_counter() - t0
        print(f"[F0.5] Login OK en {t_login:.2f}s -> status={client.status_summary}")

        # Autocomplete hotel: MIAMI
        h_dest = await client.search_destinations("hoteles", "MIAMI")
        miami_code = _extract_first_code(h_dest)
        print(f"[F0.5] inc-search hoteles('MIAMI') -> status={h_dest.get('status')}, code={miami_code}")

        # Autocomplete aéreo: BUE y MIA
        f_orig = await client.search_destinations("aereos", "BUE")
        f_dest = await client.search_destinations("aereos", "MIA")
        bue_code = _extract_first_code(f_orig, "BUE") or _extract_first_code(f_orig, "EZE")
        mia_code = _extract_first_code(f_dest, "MIA")
        print(f"[F0.5] inc-search aereos('BUE'->'MIA') -> orig_code={bue_code}, dest_code={mia_code}")

        # 1 búsqueda de hoteles
        th0 = time.perf_counter()
        hotels_html = await client.fetch_hotels_html(
            dest_code=miami_code or 1038,
            check_in="2027-02-10",
            check_out="2027-02-15",
            pax="2",
        )
        th = time.perf_counter() - th0
        hotel_names = re.findall(r'class="row nombre">([^<]+)<', hotels_html)
        hotel_prices = re.findall(
            r'class="precio-actual"><span class="moneda">(\w+)</span>\s*([\d.,]+)',
            hotels_html,
        )
        print(
            f"[F0.5] Hoteles OK en {th:.2f}s -> html_bytes={len(hotels_html)}, "
            f"tarjetas={len(hotel_names)}, muestra={list(zip(hotel_names[:3], hotel_prices[:3]))}"
        )

        # 1 búsqueda de aéreos
        tf0 = time.perf_counter()
        flight_chunks = await client.fetch_flights_html(
            orig_code=bue_code or 2835,
            dest_code=mia_code or 2624,
            departure_date="2027-02-10",
            return_date="2027-02-17",
            adults=1,
            usd=True,
            max_lazy_chunks=2,
        )
        tf = time.perf_counter() - tf0
        joined_flights = "\n".join(flight_chunks)
        flight_cards = re.findall(
            r'<div class="vuelo buscador-vuelo-flyola"([^>]*)>',
            joined_flights,
            re.S,
        )
        sample_flights = []
        for attrs_raw in flight_cards[:4]:
            attrs = dict(re.findall(r'(data-[a-z-]+)="([^"]*)"', attrs_raw))
            sample_flights.append(
                (attrs.get("data-carrier"), attrs.get("data-price"), attrs.get("data-min-segments"))
            )
        print(
            f"[F0.5] Aéreos OK en {tf:.2f}s -> chunks={len(flight_chunks)}, "
            f"tarjetas={len(flight_cards)}, muestra={sample_flights}"
        )
    finally:
        await client.close()


if __name__ == "__main__":
    asyncio.run(main())
