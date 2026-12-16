"""Guardia estricta de solo lectura para OLA Mayorista.

OLA cobra penalidades por segmentos improductivos en FlyOla/Amadeus si se crean
reservas sin emisión. Este módulo garantiza por código que ningún cliente del
sidecar pueda ejecutar acciones fuera de login, mantenimiento de sesión y
búsqueda de disponibilidad.
"""

from __future__ import annotations

from urllib.parse import parse_qsl, urlsplit

ALLOWED_PATHS: frozenset[str] = frozenset(
    {
        "/",
        "/agencia",
        "/svs/hoteles",
        "/svs/aereos",
        "/buscar/hoteles",
        "/buscar/aereos",
    }
)

FORBIDDEN_PATH_PREFIXES: tuple[str, ...] = (
    "/carrito",
    "/reserva",
    "/emitir",
    "/checkout",
    "/pago",
)

ALLOWED_XHR_ACTIONS: frozenset[str] = frozenset(
    {
        "",
        "user-login",
        "user-check",
        "user-refresh",
        "code-check",
        "hdr-message",
        "inc-search",
        "lazy-flight-chunk",
    }
)

ALLOWED_XHR_TARGETS: frozenset[str] = frozenset(
    {
        "",
        "app-form-login",
        "ola-panel-buscador::ola-panel-contenido",
        "ola-buscador-hoteles-resultado",
        "ola-buscador-aereos-resultado",
    }
)


class OlaReadOnlyViolation(PermissionError):
    """Se dispara si se intenta invocar una ruta o acción fuera de la lista blanca."""


def assert_readonly_request(
    method: str,
    url_or_path: str,
    form_data: dict[str, object] | list[tuple[str, str]] | str | None = None,
) -> None:
    """Valida que el request HTTP sea estrictamente de lectura/búsqueda."""
    upper_method = method.upper()
    if upper_method not in ("GET", "POST"):
        raise OlaReadOnlyViolation(f"Método HTTP no permitido: {method}")

    parsed = urlsplit(url_or_path)
    path = parsed.path or "/"
    lower_path = path.lower()

    for bad_prefix in FORBIDDEN_PATH_PREFIXES:
        if lower_path.startswith(bad_prefix):
            raise OlaReadOnlyViolation(f"Ruta bloqueada por guardia read-only: {path}")

    if path not in ALLOWED_PATHS:
        raise OlaReadOnlyViolation(f"Ruta fuera de la lista blanca de OLA: {path}")

    pairs: list[tuple[str, str]] = []
    if isinstance(form_data, dict):
        for k, v in form_data.items():
            if isinstance(v, (list, tuple)):
                for item in v:
                    pairs.append((str(k), str(item)))
            else:
                pairs.append((str(k), "" if v is None else str(v)))
    elif isinstance(form_data, list):
        pairs = [(str(k), str(v)) for k, v in form_data]
    elif isinstance(form_data, str) and form_data:
        pairs = parse_qsl(form_data, keep_blank_values=True)

    action = ""
    target = ""
    for k, v in pairs:
        kl = k.lower()
        if "carrito" in kl or "booking" in kl or "reserva" in kl:
            raise OlaReadOnlyViolation(f"Parámetro bloqueado por guardia read-only: {k}")
        if k == "xhr:action":
            action = v
        elif k == "xhr:target":
            target = v

    if action not in ALLOWED_XHR_ACTIONS:
        raise OlaReadOnlyViolation(f"xhr:action no permitida: {action!r}")

    if target not in ALLOWED_XHR_TARGETS:
        raise OlaReadOnlyViolation(f"xhr:target no permitido: {target!r}")
