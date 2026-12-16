"""Parsers de resultados HTML de OLA Mayorista (hoteles y aéreos) + deep links.

Convierte el HTML devuelto por `ola-buscador-hoteles-resultado` y
`ola-buscador-aereos-resultado` (+ `lazy-flight-chunk`) en estructuras JSON
normalizadas y sin tokens de reserva.
"""

from __future__ import annotations

import html as html_lib
import json
import re
from typing import Any
from urllib.parse import quote, unquote

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")

_SPANISH_MONTHS: dict[str, int] = {
    "ENE": 1,
    "FEB": 2,
    "MAR": 3,
    "ABR": 4,
    "MAY": 5,
    "JUN": 6,
    "JUL": 7,
    "AGO": 8,
    "SEP": 9,
    "SET": 9,
    "OCT": 10,
    "NOV": 11,
    "DIC": 12,
}


def strip_tags(raw: str) -> str:
    text = html_lib.unescape(_TAG_RE.sub(" ", raw or ""))
    return _WS_RE.sub(" ", text).strip()


def parse_ar_number(raw: str | None) -> float | None:
    """Convierte importes formato AR ('1.613,51' o '324.57') a float."""
    if not raw:
        return None
    s = re.sub(r"[^\d.,-]", "", raw.strip())
    if not s:
        return None
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return round(float(s), 2)
    except ValueError:
        return None


def build_ola_hotel_deeplink(
    *,
    base_url: str = "https://www.ola.com.ar",
    dest_code: str | int,
    check_in: str,
    check_out: str,
    pax: str = "2",
    hotel_name: str = "",
    sort: str = "",
) -> str:
    base = base_url.rstrip("/")
    q = f"des={quote(str(dest_code))}&dte={quote(check_in)}.{quote(check_out)}&pax={quote(pax)}"
    if hotel_name.strip():
        q += f"&nme={quote(hotel_name.strip())}&sf=PRC&st=ASC"
    elif sort == "cheapest":
        q += "&sf=PRC&st=ASC"
    return f"{base}/buscar/hoteles?{q}"


def build_ola_flight_deeplink(
    *,
    base_url: str = "https://www.ola.com.ar",
    orig_code: str | int,
    dest_code: str | int,
    departure_date: str,
    return_date: str | None = None,
    adults: int = 1,
    children: int = 0,
    infants: int = 0,
    cabin_code: str = "ECO",
    usd: bool = True,
) -> str:
    base = base_url.rstrip("/")
    parts: list[str] = []
    if not return_date:
        parts.append("tpo=OW")
    parts.append(f"des={quote(str(orig_code))}.{quote(str(dest_code))}")
    dte = (
        f"{quote(departure_date)}.{quote(return_date)}"
        if return_date
        else quote(departure_date)
    )
    parts.append(f"dte={dte}")
    parts.append(f"pax={adults}.{children}.{infants}")
    if cabin_code and cabin_code != "ECO":
        parts.append(f"cab={quote(cabin_code)}")
    if usd:
        parts.append("usd=1")
    return f"{base}/buscar/aereos?{'&'.join(parts)}"


def _extract_table_amounts(table_html: str) -> tuple[str | None, list[float]]:
    cells = re.findall(
        r'<td[^>]*class="c"[^>]*>\s*<span>([A-Za-z]{3})</span>\s*(?:<b>)?\s*([\d.,]+)',
        table_html,
        re.S,
    )
    currency = cells[0][0].upper() if cells else None
    nums = [n for _, raw in cells if (n := parse_ar_number(raw)) is not None]
    return currency, nums


def parse_hotels_html(
    html_text: str,
    *,
    base_url: str = "https://www.ola.com.ar",
    dest_code: str | int = "",
    check_in: str = "",
    check_out: str = "",
    pax: str = "2",
) -> list[dict[str, Any]]:
    """Parsea las tarjetas `<div class="hotel">` del panel de resultados."""
    if not html_text:
        return []

    starts = [m.start() for m in re.finditer(r'<div class="hotel">', html_text)]
    if not starts:
        return []
    starts.append(len(html_text))

    results: list[dict[str, Any]] = []
    for idx, (a, b) in enumerate(zip(starts, starts[1:])):
        full_card = html_text[a:b]
        # Cortar antes de la ventana modal para no duplicar selectores ni recorrer galería gigante
        card = full_card.split('<div class="hotel-modal-win"', 1)[0]

        name_m = re.search(r'class="row nombre">([^<]+)<', card)
        if not name_m:
            continue
        name = strip_tags(name_m.group(1))
        if not name:
            continue

        addr_m = re.search(r'class="row descripcion">([^<]+)<', card)
        address = strip_tags(addr_m.group(1)) if addr_m else ""

        stars = len(re.findall(r'class="estrella"', card))

        zone_m = re.search(r'<div class="zona">(.*?)</div>', card, re.S)
        zone = strip_tags(zone_m.group(1)) if zone_m else ""

        rp_m = re.search(r'<li class="rp">(.*?)</li>', card, re.S)
        th_m = re.search(r'<li class="th">(.*?)</li>', card, re.S)
        meal_plan = strip_tags(rp_m.group(1)) if rp_m else None
        room_name = strip_tags(th_m.group(1)) if th_m else None

        map_m = re.search(r"openGoogleMapCrowd\('([^']+)'\)", card)
        hotel_code = map_m.group(1) if map_m else f"ola-h-{idx}"

        sup_code_m = re.search(r'class="hotel-ola"[^>]*>([^<]+)<', card)
        supplier_code = strip_tags(sup_code_m.group(1)) if sup_code_m else None

        act_m = re.search(
            r'class="precio-actual">\s*<span class="moneda">([A-Za-z]{3})</span>\s*([\d.,]+)',
            card,
        )
        currency = act_m.group(1).upper() if act_m else "USD"
        suggested_sale = parse_ar_number(act_m.group(2)) if act_m else None

        izq_m = re.search(
            r'<table[^>]*tarifa-tabla-izq[^>]*>(.*?)</table>', card, re.S
        )
        der_m = re.search(
            r'<table[^>]*tarifa-tabla-der[^>]*>(.*?)</table>', card, re.S
        )

        izq_cur, izq_vals = _extract_table_amounts(izq_m.group(1)) if izq_m else (None, [])
        _, der_vals = _extract_table_amounts(der_m.group(1)) if der_m else (None, [])
        if izq_cur:
            currency = izq_cur

        net_agency = izq_vals[0] if len(izq_vals) >= 1 else None
        iva_agency = izq_vals[1] if len(izq_vals) >= 2 else 0.0
        mgmt_fee = izq_vals[2] if len(izq_vals) >= 3 else 0.0
        total_to_ola = izq_vals[3] if len(izq_vals) >= 4 else None

        if suggested_sale is None and len(der_vals) >= 1:
            suggested_sale = der_vals[0]
        iva_passenger = der_vals[1] if len(der_vals) >= 2 else None
        total_passenger = der_vals[3] if len(der_vals) >= 4 else None

        if net_agency is None or net_agency <= 0:
            continue

        com_m = re.search(
            r'class="tarifa-comision">[^0-9]*([\d.,]+)', card
        )
        commission = parse_ar_number(com_m.group(1)) if com_m else None

        rg_m = re.search(
            r'class="tarifa-rg".*?<span>[A-Za-z]{3}</span>\s*([\d.,]+)', card, re.S
        )
        rg5617 = parse_ar_number(rg_m.group(1)) if rg_m else None

        dest_tax_m = re.search(
            r'class="tarifa-impuestos">.*?([A-Za-z]{3})\s*([\d.,]+)', card, re.S
        )
        destination_taxes = parse_ar_number(dest_tax_m.group(2)) if dest_tax_m else None

        carrito_m = re.search(r'<div class="carrito">(.*?)</div>\s*</div>\s*</div>\s*$', card, re.S)
        carrito_html = carrito_m.group(1) if carrito_m else card[card.find('<div class="carrito">'):]
        on_request = "bajo-peticion" in carrito_html
        refundable = "no-reembolsable" not in carrito_html

        # Quitar politicas-cancelacion antes de extraer el proveedor <b style="color:...">
        carrito_wo_cxl = re.sub(
            r'<div class="politicas-cancelacion">.*?</div>\s*</div>',
            "",
            carrito_html,
            flags=re.S,
        )
        carrito_wo_cxl = re.sub(
            r'<div class="politicas-cancelacion">.*?</div>',
            "",
            carrito_wo_cxl,
            flags=re.S,
        )
        sup_matches = re.findall(
            r'<b\s+style="color:\s*#[0-9A-Fa-f]{3,6}"[^>]*>([^<]+)</b>',
            carrito_wo_cxl,
        )
        supplier = None
        for cand in reversed(sup_matches):
            cleaned = strip_tags(cand)
            # Evitar fechas tipo '13/01/2027' si quedara alguna
            if cleaned and not re.search(r"\d{2}/\d{2}/\d{4}", cleaned):
                supplier = cleaned
                break

        booking_url = (
            build_ola_hotel_deeplink(
                base_url=base_url,
                dest_code=dest_code,
                check_in=check_in,
                check_out=check_out,
                pax=pax,
                hotel_name=name,
            )
            if dest_code and check_in and check_out
            else f"{base_url.rstrip('/')}/svs/hoteles"
        )

        results.append(
            {
                "id": f"ola-{hotel_code}-{idx}",
                "hotelId": f"ola-{hotel_code}",
                "hotelName": name,
                "address": address or None,
                "zone": zone or None,
                "stars": stars if stars > 0 else None,
                "roomName": room_name,
                "mealPlan": meal_plan,
                "currency": currency,
                "net": net_agency,
                "suggestedSale": suggested_sale,
                "commissionSuggested": commission,
                "taxes": {
                    "ivaAgency": iva_agency,
                    "ivaPassenger": iva_passenger,
                    "managementFee": mgmt_fee,
                    "totalPayableToOla": total_to_ola,
                    "totalChargePassengerSuggested": total_passenger,
                    "rg5617": rg5617,
                    "destinationTaxes": destination_taxes,
                },
                "refundable": refundable,
                "onRequest": on_request,
                "supplier": supplier,
                "supplierCode": supplier_code,
                "bookingUrl": booking_url,
            }
        )

    return results


def _parse_hhmm_to_minutes(raw: str | None) -> int | None:
    if not raw:
        return None
    m = re.search(r"(\d{1,2}):(\d{2})", raw)
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def _resolve_ola_date_time(
    small_date: str,
    hhmm: str,
    anchor_iso_date: str,
) -> str:
    """Convierte ('MIÉ 20, ENE', '19:00', '2027-01-20') -> '2027-01-20T19:00:00'."""
    time_m = re.search(r"(\d{2}:\d{2})", hhmm or "")
    clean_time = time_m.group(1) if time_m else "00:00"

    if not anchor_iso_date or len(anchor_iso_date) < 10:
        return f"1970-01-01T{clean_time}:00"

    anchor_year = int(anchor_iso_date[:4])
    anchor_month = int(anchor_iso_date[5:7])

    dm = re.search(r"(\d{1,2})\s*,\s*([A-ZÁÉÍÓÚ]{3})", (small_date or "").upper())
    if not dm:
        return f"{anchor_iso_date}T{clean_time}:00"

    day = int(dm.group(1))
    mon_abbr = (
        dm.group(2)
        .replace("Á", "A")
        .replace("É", "E")
        .replace("Í", "I")
        .replace("Ó", "O")
        .replace("Ú", "U")
    )
    month = _SPANISH_MONTHS.get(mon_abbr, anchor_month)
    year = anchor_year
    if anchor_month == 12 and month == 1:
        year += 1

    return f"{year:04d}-{month:02d}-{day:02d}T{clean_time}:00"


def _parse_tramo_leg(
    group_html: str,
    default_carrier: str,
    anchor_date: str,
) -> tuple[dict[str, Any] | None, dict[str, int]]:
    """Extrae un tramo (`outbound` o `inbound`) y su equipaje desde `bf-tramo-group`."""
    # Elegir el bloque seleccionado (data-bf-tramo-selected="1") o el primero
    blocks = [
        m.start()
        for m in re.finditer(r'<div class="bf-tramo-block"', group_html)
    ]
    selected_block = group_html
    if blocks:
        blocks.append(len(group_html))
        for a, b in zip(blocks, blocks[1:]):
            chunk = group_html[a:b]
            if 'data-bf-tramo-selected="1"' in chunk or a == blocks[0]:
                selected_block = chunk
                if 'data-bf-tramo-selected="1"' in chunk:
                    break

    carry_on = 1 if "bagi carry on" in selected_block else 0
    checked = 1 if "bagi bag on" in selected_block else 0
    personal = 1 if "bagi hand on" in selected_block else 0
    bags = {"carryOn": carry_on, "checked": checked, "personalItem": personal}

    leg_dur_m = re.search(
        r'<div class="time">\s*<small>Duraci[^<]*</small>\s*<div>([^<]+)</div>',
        selected_block,
        re.S | re.I,
    )
    leg_duration = _parse_hhmm_to_minutes(leg_dur_m.group(1)) if leg_dur_m else None

    seg_starts = [m.start() for m in re.finditer(r'<div class="seg">', selected_block)]
    segments: list[dict[str, Any]] = []
    if seg_starts:
        # Cortar antes de bf-tramo-detail para no mezclar el último segmento con branded fares
        detail_pos = selected_block.find('<div class="bf-tramo-detail">')
        end_limit = detail_pos if detail_pos != -1 else len(selected_block)
        seg_bounds = [s for s in seg_starts if s < end_limit] + [end_limit]

        for sa, sb in zip(seg_bounds, seg_bounds[1:]):
            seg_html = selected_block[sa:sb]
            fno_m = re.search(r"Vuelo n[^0-9A-Z]*([A-Z0-9]+)", seg_html, re.I)
            op_m = re.search(r"Operado por\s*([^-<\n]+)", seg_html, re.I)
            ac_m = re.search(r"Modelo de avi[oó]n\s*([^-<\n]+)", seg_html, re.I)

            endpoints = re.findall(
                r'<div class="f">\s*<div class="des">\s*<small>([^<]+)</small>\s*<div>\s*(\d{2}:\d{2})\s+([A-Z]{3})\s*</div>',
                seg_html,
                re.S,
            )
            if len(endpoints) < 2:
                continue

            (dep_day, dep_hm, dep_iata), (arr_day, arr_hm, arr_iata) = endpoints[0], endpoints[1]
            seg_dur_m = re.search(r'<div class="time">Duraci[^0-9]*(\d{1,2}:\d{2})', seg_html, re.I)

            segments.append(
                {
                    "from": dep_iata.strip(),
                    "to": arr_iata.strip(),
                    "departsAt": _resolve_ola_date_time(dep_day, dep_hm, anchor_date),
                    "arrivesAt": _resolve_ola_date_time(arr_day, arr_hm, anchor_date),
                    "carrier": default_carrier,
                    "operatingCarrier": strip_tags(op_m.group(1)) if op_m else None,
                    "flightNumber": fno_m.group(1).strip() if fno_m else None,
                    "aircraft": strip_tags(ac_m.group(1)) if ac_m else None,
                    "durationMinutes": _parse_hhmm_to_minutes(seg_dur_m.group(1)) if seg_dur_m else None,
                }
            )

    if not segments:
        return None, bags

    leg = {
        "carrier": default_carrier,
        "durationMinutes": leg_duration,
        "stops": max(0, len(segments) - 1),
        "segments": segments,
    }
    return leg, bags


def _decode_json_attr(raw_val: str | None) -> dict[str, Any]:
    if not raw_val:
        return {}
    try:
        # En el HTML de OLA, el JSON externo escapa comillas con &quot; mientras que
        # el fragmento HTML interno viene URL-encoded (%3Cdiv%20class%3D%22...).
        # Orden correcto: 1) html.unescape -> 2) json.loads -> 3) unquote de cada valor.
        unescaped_json = html_lib.unescape(raw_val)
        obj = json.loads(unescaped_json)
        if not isinstance(obj, dict):
            return {}
        return {
            k: html_lib.unescape(unquote(v)) if isinstance(v, str) else v
            for k, v in obj.items()
        }
    except Exception:
        return {}


def _parse_fare_breakdown(attr_raw: str | None, currency: str) -> dict[str, float | None]:
    by_cur = _decode_json_attr(attr_raw)
    snippet = str(by_cur.get(currency) or next(iter(by_cur.values()), "") or "")
    if not snippet:
        return {"baseFare": None, "commission": None, "taxes": None}
    tot_m = re.search(r'<tr class="desglose-total">(.*?)</tr>', snippet, re.S)
    row = tot_m.group(1) if tot_m else snippet
    nums = [
        n
        for raw in re.findall(r'class="n">[^0-9]*([\d.,]+)<', row)
        if (n := parse_ar_number(raw)) is not None
    ]
    return {
        "baseFare": nums[0] if len(nums) >= 1 else None,
        "commission": nums[1] if len(nums) >= 2 else None,
        "taxes": nums[2] if len(nums) >= 3 else None,
    }


def _parse_change_cancel(attr_raw: str | None, currency: str) -> dict[str, Any]:
    by_cur = _decode_json_attr(attr_raw)
    snippet = str(by_cur.get(currency) or next(iter(by_cur.values()), "") or "")
    if not snippet:
        return {"changeable": None, "refundable": None, "changePenalty": None}
    antes_m = re.search(
        r"<td>\s*ANTES\s*</td>\s*<td[^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>",
        snippet,
        re.S | re.I,
    )
    if not antes_m:
        return {"changeable": None, "refundable": None, "changePenalty": None}

    chg_txt = strip_tags(antes_m.group(1))
    ref_txt = strip_tags(antes_m.group(2))

    def _classify(txt: str) -> bool | None:
        low = txt.lower()
        if "no permite" in low or "no reembolsable" in low:
            return False
        if "consultar" in low or not low:
            return None
        return True

    changeable = _classify(chg_txt)
    refundable = _classify(ref_txt)
    return {
        "changeable": changeable,
        "refundable": refundable,
        "changePenalty": chg_txt if changeable else None,
    }


def parse_flights_html(
    html_chunks: list[str] | str,
    *,
    base_url: str = "https://www.ola.com.ar",
    orig_code: str | int = "",
    dest_code: str | int = "",
    departure_date: str = "",
    return_date: str | None = None,
    adults: int = 1,
    children: int = 0,
    infants: int = 0,
    cabin_class: str = "economy",
    cabin_code: str = "ECO",
) -> list[dict[str, Any]]:
    """Parsea las tarjetas `div.vuelo.buscador-vuelo-flyola` a itinerarios limpios."""
    combined = (
        "\n".join(html_chunks)
        if isinstance(html_chunks, list)
        else str(html_chunks or "")
    )
    if not combined:
        return []

    starts = [
        m.start()
        for m in re.finditer(r'<div class="vuelo buscador-vuelo-flyola"', combined)
    ]
    if not starts:
        return []
    starts.append(len(combined))

    deep_link = (
        build_ola_flight_deeplink(
            base_url=base_url,
            orig_code=orig_code,
            dest_code=dest_code,
            departure_date=departure_date,
            return_date=return_date,
            adults=adults,
            children=children,
            infants=infants,
            cabin_code=cabin_code,
            usd=True,
        )
        if orig_code and dest_code and departure_date
        else f"{base_url.rstrip('/')}/svs/aereos"
    )

    itineraries: list[dict[str, Any]] = []
    for idx, (a, b) in enumerate(zip(starts, starts[1:])):
        card = combined[a:b]
        open_tag_end = card.find(">")
        if open_tag_end == -1:
            continue
        open_tag = card[:open_tag_end]
        attrs = dict(re.findall(r'(data-[a-z0-9-]+)="([^"]*)"', open_tag))

        carrier = (attrs.get("data-carrier") or "").strip().upper()
        price = parse_ar_number(attrs.get("data-price"))
        if not carrier or price is None or price <= 0:
            continue

        cur_m = re.search(r'data-values-currency="([A-Za-z]{3})"', card)
        currency = cur_m.group(1).upper() if cur_m else "USD"

        group_starts = [
            (int(m.group(1)), m.start())
            for m in re.finditer(
                r'<div class="bf-tramo-group"[^>]*data-bf-tramo-group="(\d+)"',
                card,
            )
        ]
        if not group_starts:
            continue

        tarifa_pos = card.find('<div class="tarifa">')
        group_end_limit = tarifa_pos if tarifa_pos != -1 else len(card)

        groups_by_num: dict[int, str] = {}
        for pos_i, (g_num, g_start) in enumerate(group_starts):
            g_end = (
                group_starts[pos_i + 1][1]
                if pos_i + 1 < len(group_starts)
                else group_end_limit
            )
            groups_by_num[g_num] = card[g_start:g_end]

        outbound, out_bags = _parse_tramo_leg(
            groups_by_num.get(1, ""), carrier, departure_date
        )
        if not outbound:
            continue

        inbound = None
        in_bags = out_bags
        if 2 in groups_by_num:
            inbound, in_bags = _parse_tramo_leg(
                groups_by_num[2], carrier, return_date or departure_date
            )

        bags = {
            "carryOn": min(out_bags["carryOn"], in_bags["carryOn"]),
            "checked": min(out_bags["checked"], in_bags["checked"]),
        }

        com_attr_m = re.search(r'data-bf-com-by-currency="([^"]*)"', card)
        cxl_attr_m = re.search(
            r'data-bf-cambios-cancelaciones-by-currency="([^"]*)"', card
        )
        fare_breakdown = _parse_fare_breakdown(
            com_attr_m.group(1) if com_attr_m else None, currency
        )
        conditions = _parse_change_cancel(
            cxl_attr_m.group(1) if cxl_attr_m else None, currency
        )

        # Clave estable sin exponer booking-code
        out_sig = "-".join(
            f"{s['carrier']}{s.get('flightNumber') or ''}" for s in outbound["segments"]
        )
        in_sig = (
            "-".join(
                f"{s['carrier']}{s.get('flightNumber') or ''}"
                for s in inbound["segments"]
            )
            if inbound
            else "ow"
        )
        ref = f"{out_sig}_{in_sig}_{idx}"

        itineraries.append(
            {
                "ref": ref,
                "carrier": carrier,
                "price": price,
                "currency": currency,
                "cabinClass": cabin_class,
                "outbound": outbound,
                "inbound": inbound,
                "bags": bags,
                "fareBreakdown": fare_breakdown,
                "conditions": conditions,
                "bookingUrl": deep_link,
            }
        )

    return itineraries
