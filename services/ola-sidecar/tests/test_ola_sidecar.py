"""Tests unitarios de guardia read-only, parser XHR y parsers HTML de OLA."""

from __future__ import annotations

from pathlib import Path

import pytest

from client import parse_ola_xhr_response
from guard import OlaReadOnlyViolation, assert_readonly_request
from parsers import (
    build_ola_flight_deeplink,
    build_ola_hotel_deeplink,
    parse_ar_number,
    parse_flights_html,
    parse_hotels_html,
)

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def test_parse_ar_number() -> None:
    assert parse_ar_number("1.613,51") == 1613.51
    assert parse_ar_number("USD 392,08") == 392.08
    assert parse_ar_number("324.57") == 324.57
    assert parse_ar_number("") is None


def test_guard_allows_search_and_blocks_booking() -> None:
    assert_readonly_request(
        "POST",
        "/buscar/hoteles?des=1038&dte=2027-01-15.2027-01-22&pax=2",
        [("xhr:request", "1"), ("xhr:target", "ola-buscador-hoteles-resultado")],
    )
    assert_readonly_request(
        "POST",
        "/buscar/aereos",
        [("xhr:request", "1"), ("xhr:action", "inc-search"), ("q", "MIA")],
    )

    with pytest.raises(OlaReadOnlyViolation):
        assert_readonly_request("GET", "/carrito")

    with pytest.raises(OlaReadOnlyViolation):
        assert_readonly_request("GET", "/reservar?bc=abc")

    with pytest.raises(OlaReadOnlyViolation):
        assert_readonly_request(
            "POST",
            "/buscar/hoteles",
            [("xhr:action", "add-to-cart")],
        )

    with pytest.raises(OlaReadOnlyViolation):
        assert_readonly_request(
            "POST",
            "/buscar/aereos",
            [("booking_code", "123")],
        )


def test_parse_ola_xhr_response_hybrid() -> None:
    raw = (
        '{"status":"OK","data":{"status":"LOGGED_IN"}}'
        "<!-- { #TEMPLATE::ola-buscador-hoteles-resultado } -->"
        '<div class="hotel"><div class="row nombre">Test</div></div>'
    )
    parsed = parse_ola_xhr_response(raw)
    assert parsed.payload["status"] == "OK"
    assert "ola-buscador-hoteles-resultado" in parsed.templates
    assert "Test" in parsed.templates["ola-buscador-hoteles-resultado"]


def test_deeplinks() -> None:
    h_url = build_ola_hotel_deeplink(
        dest_code=1038,
        check_in="2027-01-15",
        check_out="2027-01-22",
        pax="2",
        hotel_name="Holiday Inn",
    )
    assert h_url == (
        "https://www.ola.com.ar/buscar/hoteles?"
        "des=1038&dte=2027-01-15.2027-01-22&pax=2&nme=Holiday%20Inn&sf=PRC&st=ASC"
    )

    f_url = build_ola_flight_deeplink(
        orig_code=281,
        dest_code=1038,
        departure_date="2027-02-10",
        return_date="2027-02-17",
        adults=2,
        children=1,
        infants=0,
    )
    assert f_url == (
        "https://www.ola.com.ar/buscar/aereos?"
        "des=281.1038&dte=2027-02-10.2027-02-17&pax=2.1.0&usd=1"
    )


def test_parse_hotels_fixture() -> None:
    html_sample = (FIXTURES_DIR / "hotels_sample.html").read_text(encoding="utf-8")
    hotels = parse_hotels_html(
        html_sample,
        dest_code=1038,
        check_in="2027-01-15",
        check_out="2027-01-22",
        pax="2",
    )
    assert len(hotels) == 3

    first = hotels[0]
    assert first["hotelName"] == "Holiday Inn Miami Beach - Oceanfront by IHG"
    assert first["stars"] == 3
    assert first["currency"] == "USD"
    assert first["net"] == 1387.62
    assert first["suggestedSale"] == 1613.51
    assert first["commissionSuggested"] == 225.89
    assert first["taxes"]["ivaAgency"] == 16.94
    assert first["taxes"]["managementFee"] == 21.07
    assert first["taxes"]["totalPayableToOla"] == 1425.63
    assert first["taxes"]["rg5617"] == 392.08
    assert first["taxes"]["destinationTaxes"] == 255.36
    assert first["refundable"] is False
    assert first["onRequest"] is True
    assert first["supplier"] == "HotelBeds"
    assert "des=1038" in first["bookingUrl"]


def test_parse_flights_fixture() -> None:
    html_sample = (FIXTURES_DIR / "flights_sample.html").read_text(encoding="utf-8")
    flights = parse_flights_html(
        html_sample,
        orig_code=2835,
        dest_code=2624,
        departure_date="2027-01-20",
        return_date="2027-01-27",
        adults=1,
    )
    assert len(flights) == 3

    f0 = flights[0]
    assert f0["carrier"] == "AR"
    assert f0["price"] == 1961.98
    assert f0["currency"] == "USD"
    assert f0["bags"] == {"carryOn": 1, "checked": 0}
    assert f0["fareBreakdown"] == {
        "baseFare": 1833.0,
        "commission": 219.96,
        "taxes": 348.94,
    }
    assert f0["conditions"]["changeable"] is True
    assert f0["conditions"]["refundable"] is False

    out = f0["outbound"]
    assert out["stops"] == 1
    assert out["durationMinutes"] == 720
    assert out["segments"][0]["from"] == "TUC"
    assert out["segments"][0]["to"] == "EZE"
    assert out["segments"][0]["departsAt"] == "2027-01-20T19:00:00"
    assert out["segments"][1]["to"] == "PUJ"
    assert out["segments"][1]["arrivesAt"] == "2027-01-21T06:00:00"

    inb = f0["inbound"]
    assert inb is not None
    assert inb["segments"][0]["from"] == "PUJ"
    assert inb["segments"][-1]["to"] == "TUC"
    assert "/reservar" not in f0["bookingUrl"]


# ---------------------------------------------------------------------------
# Más resultados + orden "más barato" pedido a OLA
# ---------------------------------------------------------------------------

def _hotels_page(pn_links: list[int], marker: str) -> str:
    pag = "".join(f'<a onclick="return pub.buscar.hoteles.setParams({{pn:{n}}})">x</a>' for n in pn_links)
    return f'<div class="paginacion">{pag}</div><div class="hotel">{marker}</div>'


def test_fetch_hotels_pide_menor_precio_y_pagina() -> None:
    import asyncio

    from client import OlaClient, OlaConfig, OlaXhrResponse

    client = OlaClient(OlaConfig())
    calls: list[str] = []

    async def fake_login() -> None:
        return None

    async def fake_xhr(path: str, *, referer_path: str = "", target: str | None = None, **_: object):
        calls.append(path)
        if not target:
            return OlaXhrResponse(payload={}, templates={})
        pn = int(path.split("&pn=")[1]) if "&pn=" in path else 0
        return OlaXhrResponse(
            payload={},
            templates={"ola-buscador-hoteles-resultado": _hotels_page([50, 100], f"P{pn}")},
        )

    client.ensure_logged_in = fake_login  # type: ignore[method-assign]
    client.xhr_post = fake_xhr  # type: ignore[method-assign]

    html = asyncio.run(
        client.fetch_hotels_html(dest_code=1038, check_in="2027-03-10", check_out="2027-03-15", max_pages=5)
    )
    # Todas las requests llevan el orden "Menor precio" de OLA.
    assert all("sf=PRC&st=ASC" in c for c in calls)
    # Solo pide las páginas que el paginador anuncia (pn=50, pn=100), no 5.
    assert [c for c in calls if "&pn=" in c] == [calls[0] + "&pn=50", calls[0] + "&pn=100"]
    assert "P0" in html and "P50" in html and "P100" in html


def test_fetch_hotels_recommended_no_fuerza_orden() -> None:
    import asyncio

    from client import OlaClient, OlaConfig, OlaXhrResponse

    client = OlaClient(OlaConfig())
    calls: list[str] = []

    async def fake_login() -> None:
        return None

    async def fake_xhr(path: str, **_: object):
        calls.append(path)
        return OlaXhrResponse(payload={}, templates={"ola-buscador-hoteles-resultado": _hotels_page([], "P0")})

    client.ensure_logged_in = fake_login  # type: ignore[method-assign]
    client.xhr_post = fake_xhr  # type: ignore[method-assign]
    asyncio.run(
        client.fetch_hotels_html(dest_code=1038, check_in="2027-03-10", check_out="2027-03-15", sort="recommended")
    )
    assert all("sf=" not in c for c in calls)


def test_dedupe_hotels_queda_la_mas_barata() -> None:
    from main import _dedupe_hotels, _hotel_price_key

    hotels = [
        {"hotelId": "ola-h1", "net": 300.0},
        {"hotelId": "ola-h2", "net": 100.0},
        {"hotelId": "ola-h1", "net": 250.0},
    ]
    out = _dedupe_hotels(hotels)
    assert [h["hotelId"] for h in out] == ["ola-h1", "ola-h2"]
    assert out[0]["net"] == 250.0
    assert [h["hotelId"] for h in sorted(out, key=_hotel_price_key)] == ["ola-h2", "ola-h1"]


def test_hotel_deeplink_cheapest() -> None:
    url = build_ola_hotel_deeplink(dest_code=1038, check_in="2027-01-15", check_out="2027-01-22", sort="cheapest")
    assert url.endswith("pax=2&sf=PRC&st=ASC")
