"""Cliente HTTP + Socket.IO de solo lectura para el portal B2B de OLA Mayorista."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

import httpx
import pyotp
import websockets
from dotenv import dotenv_values

from guard import assert_readonly_request

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

_TEMPLATE_SPLIT_RE = re.compile(r"<!--\s*\{\s*#TEMPLATE::([^\s}]+)\s*\}\s*-->")
_APP_INIT_RE = re.compile(
    r"app\.Init\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*\)"
)


HOTELS_PAGE_SIZE = 50
"""OLA pagina los hoteles de a 50 (`pn=0, 50, 100…`)."""
HOTELS_MAX_PAGES_CAP = 6
"""Tope duro de páginas por búsqueda (300 hoteles), para mantener ritmo humano."""
FLIGHTS_MAX_LAZY_CHUNKS_CAP = 20
"""Tope duro de chunks lazy de aéreos (10 tarjetas c/u) por búsqueda."""


class OlaClientError(RuntimeError):
    """Error operativo del cliente OLA (sin datos sensibles)."""


class OlaChallengeDetectedError(OlaClientError):
    """Se detectó un desafío anti-bot / CAPTCHA / bloqueo perimetral."""


class OlaAuthError(OlaClientError):
    """Fallo de autenticación (no reintentar a ciegas para no bloquear la cuenta)."""


@dataclass
class OlaXhrResponse:
    payload: dict[str, Any]
    templates: dict[str, str] = field(default_factory=dict)


def parse_ola_xhr_response(raw_text: str) -> OlaXhrResponse:
    """Separa el encabezado JSON y los bloques HTML `<!-- { #TEMPLATE::... } -->`."""
    stripped = raw_text.lstrip("\ufeff \t\r\n")
    if not stripped:
        raise OlaClientError("Respuesta XHR vacía de OLA")

    decoder = json.JSONDecoder()
    try:
        payload, end_idx = decoder.raw_decode(stripped)
    except json.JSONDecodeError as exc:
        raise OlaClientError(
            f"Respuesta XHR no comienza con JSON válido (pos={exc.pos})"
        ) from exc

    if not isinstance(payload, dict):
        raise OlaClientError("Encabezado JSON de OLA no es un objeto")

    rest = stripped[end_idx:]
    templates: dict[str, str] = {}
    if "#TEMPLATE::" in rest:
        parts = _TEMPLATE_SPLIT_RE.split(rest)
        # parts = [preamble, name1, html1, name2, html2, ...]
        for i in range(1, len(parts) - 1, 2):
            templates[parts[i].strip()] = parts[i + 1]

    return OlaXhrResponse(payload=payload, templates=templates)


def _check_for_challenge(resp: httpx.Response) -> None:
    """Aborta de inmediato si Cloudflare o el sitio presenta un challenge/CAPTCHA."""
    if resp.headers.get("cf-mitigated"):
        raise OlaChallengeDetectedError(
            f"Cloudflare challenge detectado (HTTP {resp.status_code}, cf-mitigated)"
        )
    if resp.status_code in (403, 429):
        raise OlaChallengeDetectedError(
            f"Acceso rechazado por el servidor/WAF (HTTP {resp.status_code})"
        )
    if resp.status_code >= 500:
        raise OlaClientError(f"Error HTTP {resp.status_code} desde OLA")

    # Solo inspeccionamos cuerpos cortos por marcadores de páginas de challenge.
    if len(resp.text) < 40_000:
        low = resp.text.lower()
        for marker in (
            "cf-turnstile",
            "challenges.cloudflare.com",
            "<title>just a moment...</title>",
            "g-recaptcha",
            "h-captcha",
        ):
            if marker in low:
                raise OlaChallengeDetectedError(
                    f"Página gated por challenge anti-bot ({marker}); detenido sin evadir."
                )


@dataclass
class OlaConfig:
    base_url: str = "https://www.ola.com.ar"
    ws_url: str = "wss://websocket.ola.com.ar"
    username: str = ""
    password: str = ""
    totp_secret: str = ""
    totp_digits: int = 6
    totp_period: int = 30
    totp_algorithm: str = "SHA1"
    cache_dir: Path = field(default_factory=lambda: Path(".cache/ola-sidecar"))

    @classmethod
    def from_env(cls, env_file: Path | None = None, cache_dir: Path | None = None) -> "OlaConfig":
        sidecar_dir = Path(__file__).resolve().parent
        repo_root = sidecar_dir.parent.parent
        resolved_env = env_file or (sidecar_dir / ".env")
        file_vals = dotenv_values(resolved_env) if resolved_env.exists() else {}

        def _get(key: str, default: str = "") -> str:
            val = os.environ.get(key) or file_vals.get(key)
            return str(val).strip() if val is not None else default

        return cls(
            base_url=_get("OLA_BASE_URL", "https://www.ola.com.ar").rstrip("/"),
            ws_url=_get("OLA_WS_URL", "wss://websocket.ola.com.ar").rstrip("/"),
            username=_get("OLA_USER"),
            password=_get("OLA_PASS"),
            totp_secret=_get("OLA_TOTP_SECRET").replace(" ", ""),
            totp_digits=int(_get("OLA_TOTP_DIGITS", "6") or "6"),
            totp_period=int(_get("OLA_TOTP_PERIOD", "30") or "30"),
            totp_algorithm=_get("OLA_TOTP_ALGORITHM", "SHA1").upper(),
            cache_dir=cache_dir or (repo_root / ".cache" / "ola-sidecar"),
        )

    def build_totp(self) -> pyotp.TOTP:
        alg_map = {
            "SHA1": hashlib.sha1,
            "SHA256": hashlib.sha256,
            "SHA512": hashlib.sha512,
        }
        digest = alg_map.get(self.totp_algorithm, hashlib.sha1)
        return pyotp.TOTP(
            self.totp_secret,
            digits=self.totp_digits,
            interval=self.totp_period,
            digest=digest,
        )


class OlaSocketSession:
    """Mantiene vivo el canal Engine.IO v4 / Socket.IO v4 que provee `ws:id`."""

    def __init__(self, ws_url: str, base_url: str, uid: str) -> None:
        self.ws_url = ws_url
        self.base_url = base_url
        self.uid = uid
        self.sid: str = ""
        self.last_progress: str = ""
        self._ws: Any = None
        self._reader_task: asyncio.Task[None] | None = None

    @property
    def connected(self) -> bool:
        return bool(self._ws is not None and self.sid and self._reader_task and not self._reader_task.done())

    async def connect(self, timeout_s: float = 10.0) -> str:
        await self.close()
        uri = f"{self.ws_url}/socket.io/?uid={quote(self.uid)}&EIO=4&transport=websocket"
        self._ws = await asyncio.wait_for(
            websockets.connect(
                uri,
                origin=self.base_url,
                user_agent_header=DEFAULT_USER_AGENT,
                ping_interval=None,
            ),
            timeout=timeout_s,
        )
        await self._ws.send("40")

        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            rem = max(0.5, deadline - time.monotonic())
            raw = await asyncio.wait_for(self._ws.recv(), timeout=rem)
            msg = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
            if msg == "2":
                await self._ws.send("3")
            elif msg.startswith("40"):
                body = msg[2:].strip()
                data = json.loads(body) if body else {}
                self.sid = str(data.get("sid") or "")
                if self.sid:
                    break

        if not self.sid:
            await self.close()
            raise OlaClientError("Socket.IO de OLA no devolvió sid (ws:id)")

        self._reader_task = asyncio.create_task(self._pump_loop())
        return self.sid

    async def _pump_loop(self) -> None:
        try:
            while self._ws is not None:
                raw = await self._ws.recv()
                msg = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
                if msg == "2":
                    await self._ws.send("3")
                elif msg.startswith("42"):
                    try:
                        ev = json.loads(msg[2:])
                        if (
                            isinstance(ev, list)
                            and len(ev) >= 2
                            and str(ev[0]).startswith("search-progress")
                            and isinstance(ev[1], dict)
                        ):
                            self.last_progress = str(ev[1].get("text") or "")
                    except Exception:
                        pass
        except Exception:
            pass

    async def emit_event(self, event: str, payload: dict[str, Any]) -> None:
        if self._ws is not None:
            try:
                await self._ws.send(f'42["{event}",{json.dumps(payload)}]')
            except Exception:
                pass

    async def close(self) -> None:
        if self._reader_task is not None:
            self._reader_task.cancel()
            self._reader_task = None
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None
        self.sid = ""


class OlaClient:
    """Cliente de búsqueda OLA con sesión persistente, keep-alive y límite de concurrencia 1."""

    def __init__(self, config: OlaConfig) -> None:
        self.config = config
        self._http: httpx.AsyncClient | None = None
        self._ws: OlaSocketSession | None = None
        self._uid: str = ""
        self._xhr_counter: int = 0
        self._logged_in: bool = False
        self._refresh_interval_s: int = 600
        self._last_check_ts: float = 0.0
        self._last_totp_step: int = -1
        self._permanent_auth_failure: str | None = None
        self._auth_lock = asyncio.Lock()
        self._search_lock = asyncio.Lock()
        self._keepalive_task: asyncio.Task[None] | None = None

    @property
    def session_file(self) -> Path:
        return self.config.cache_dir / "session.json"

    @property
    def status_summary(self) -> dict[str, Any]:
        return {
            "loggedIn": self._logged_in,
            "wsConnected": bool(self._ws and self._ws.connected),
            "lastCheckAgeSec": round(time.time() - self._last_check_ts, 1) if self._last_check_ts else None,
            "permanentAuthError": self._permanent_auth_failure,
            "lastProgress": self._ws.last_progress if self._ws else "",
        }

    def _next_xhr_id(self) -> str:
        self._xhr_counter += 1
        return f"Http{self._xhr_counter}"

    async def _ensure_http(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self.config.base_url,
                headers={
                    "User-Agent": DEFAULT_USER_AGENT,
                    "Accept": "*/*",
                    "Accept-Language": "es-AR,es;q=0.9,en;q=0.8",
                    "Origin": self.config.base_url,
                },
                follow_redirects=True,
                timeout=httpx.Timeout(90.0, connect=15.0),
            )
            self._load_persisted_cookies()
        return self._http

    def _load_persisted_cookies(self) -> None:
        if self._http is None or not self.session_file.exists():
            return
        try:
            raw = json.loads(self.session_file.read_text(encoding="utf-8"))
            self._uid = str(raw.get("uid") or "")
            for c in raw.get("cookies", []):
                if c.get("name") and c.get("value"):
                    self._http.cookies.set(
                        c["name"],
                        c["value"],
                        domain=c.get("domain") or "www.ola.com.ar",
                        path=c.get("path") or "/",
                    )
        except Exception:
            pass

    def _save_persisted_cookies(self) -> None:
        if self._http is None:
            return
        try:
            self.config.cache_dir.mkdir(parents=True, exist_ok=True)
            cookies = [
                {
                    "name": c.name,
                    "value": c.value,
                    "domain": c.domain,
                    "path": c.path,
                }
                for c in self._http.cookies.jar
            ]
            self.session_file.write_text(
                json.dumps({"uid": self._uid, "savedAt": time.time(), "cookies": cookies}),
                encoding="utf-8",
            )
        except Exception:
            pass

    async def _bootstrap_home_and_ws(self) -> None:
        http = await self._ensure_http()
        if not self._uid:
            assert_readonly_request("GET", "/")
            resp = await http.get("/", headers={"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"})
            _check_for_challenge(resp)
            m = _APP_INIT_RE.search(resp.text)
            if m:
                self._uid, init_status, ws_url = m.group(1), m.group(2), m.group(3)
                if ws_url:
                    self.config.ws_url = ws_url.rstrip("/")
                if init_status == "LOGGED_IN":
                    self._logged_in = True
            else:
                # Fallback desde cookie OlaFront[1][uid]
                for c in http.cookies.jar:
                    if "uid" in c.name.lower() and c.value:
                        self._uid = c.value
                        break
            if not self._uid:
                raise OlaClientError("No se encontró app.Init UID en la portada de OLA")

        if self._ws is None or not self._ws.connected or self._ws.uid != self._uid:
            self._ws = OlaSocketSession(self.config.ws_url, self.config.base_url, self._uid)
            await self._ws.connect()

    async def xhr_post(
        self,
        path_with_query: str,
        *,
        referer_path: str = "/",
        action: str = "",
        target: str = "",
        auto: bool = False,
        extra_fields: list[tuple[str, str]] | None = None,
    ) -> OlaXhrResponse:
        """Envía una petición XHR con el envoltorio exacto `app.xhrRequest` de JBX."""
        await self._bootstrap_home_and_ws()
        http = await self._ensure_http()
        ws_id = self._ws.sid if self._ws else ""

        fields: list[tuple[str, str]] = [
            ("ws:id", ws_id),
            ("xhr:id", self._next_xhr_id()),
            ("xhr:request", "1"),
        ]
        if auto:
            fields.append(("xhr:auto", "1"))
        if target:
            fields.append(("xhr:target", target))
        if action:
            fields.append(("xhr:action", action))
        if extra_fields:
            fields.extend(extra_fields)

        full_referer = (
            referer_path
            if referer_path.startswith("http")
            else f"{self.config.base_url}{referer_path}"
        )
        fields.append(("xhr:referer", full_referer))

        assert_readonly_request("POST", path_with_query, fields)

        encoded_body = urlencode(fields).encode("utf-8")
        resp = await http.post(
            path_with_query,
            content=encoded_body,
            headers={
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                "Referer": full_referer,
            },
        )
        _check_for_challenge(resp)
        return parse_ola_xhr_response(resp.text)

    async def check_session(self, origin: str = "activity") -> bool:
        """Ejecuta `user-check` para verificar o renovar la sesión activa."""
        res = await self.xhr_post(
            "/",
            referer_path="/",
            action="user-check",
            auto=True,
            extra_fields=[("event:origin", origin)],
        )
        data = res.payload.get("data") or {}
        status = str(data.get("status") or res.payload.get("status") or "")
        self._logged_in = status == "LOGGED_IN"
        if self._logged_in:
            self._last_check_ts = time.time()
            refresh = int(data.get("refresh") or 600)
            if refresh > 30:
                self._refresh_interval_s = refresh
            self._save_persisted_cookies()
        return self._logged_in

    async def ensure_logged_in(self) -> None:
        """Garantiza sesión autenticada usando cookies previas o login TOTP single-flight."""
        if self._permanent_auth_failure:
            raise OlaAuthError(
                f"Login bloqueado preventivamente tras error previo ({self._permanent_auth_failure}). "
                "Revisá las credenciales antes de reiniciar."
            )

        if self._logged_in and (time.time() - self._last_check_ts) < 240:
            return

        async with self._auth_lock:
            if self._permanent_auth_failure:
                raise OlaAuthError(
                    f"Login bloqueado preventivamente ({self._permanent_auth_failure})."
                )
            if self._logged_in and (time.time() - self._last_check_ts) < 240:
                return

            await self._bootstrap_home_and_ws()

            # 1) Probar si la cookie actual ya está autenticada
            try:
                if await self.check_session("initialization"):
                    self._ensure_keepalive_loop()
                    return
            except OlaChallengeDetectedError:
                raise
            except Exception:
                pass

            # 2) Login completo (Paso 1 -> second_factor -> Paso 2 con TOTP)
            if not (self.config.username and self.config.password and self.config.totp_secret):
                raise OlaAuthError(
                    "Faltan OLA_USER, OLA_PASS u OLA_TOTP_SECRET en services/ola-sidecar/.env"
                )

            step1_fields = [
                ("login:user", self.config.username),
                ("login:pass", self.config.password),
                *[("login:2fa[]", "") for _ in range(self.config.totp_digits)],
                ("event:origin", ".app-form-login"),
                ("login:options", ""),
            ]
            step1 = await self.xhr_post(
                "/",
                referer_path="/",
                action="user-login",
                extra_fields=step1_fields,
            )
            data1 = step1.payload.get("data") or {}
            st1 = str(data1.get("status") or "")

            if st1 == "LOGGED_IN":
                self._on_login_success(data1)
                return

            if data1.get("loginAttemptsExceeded") == 1 or st1 in (
                "INVALID_ACCOUNT",
                "INACTIVE_ACCOUNT",
                "EXPIRED_PASSWORD",
            ):
                self._permanent_auth_failure = st1 or "LOGIN_REJECTED"
                raise OlaAuthError(f"OLA rechazó el paso 1 de login: status={self._permanent_auth_failure}")

            if not data1.get("second_factor") and st1 != "EMPTY_SECOND_FACTOR":
                self._permanent_auth_failure = st1 or "UNEXPECTED_STEP1"
                raise OlaAuthError(
                    f"Respuesta inesperada en paso 1 de login (status={st1!r}, second_factor={data1.get('second_factor')!r})"
                )

            # Evitar borde de ventana TOTP o reutilizar el mismo time-step
            period = max(15, self.config.totp_period)
            now = time.time()
            rem = period - (now % period)
            cur_step = int(now // period)
            if rem < 4.0 or cur_step == self._last_totp_step:
                await asyncio.sleep(rem + 0.6)

            totp = self.config.build_totp()
            code = totp.now()
            self._last_totp_step = int(time.time() // period)

            step2_fields = [
                ("login:user", self.config.username),
                ("login:pass", self.config.password),
                *[("login:2fa[]", ch) for ch in code],
                ("event:origin", ".app-form-login"),
                ("login:options", ""),
            ]
            step2 = await self.xhr_post(
                "/",
                referer_path="/",
                action="user-login",
                extra_fields=step2_fields,
            )
            data2 = step2.payload.get("data") or {}
            st2 = str(data2.get("status") or "")
            if st2 != "LOGGED_IN":
                self._permanent_auth_failure = st2 or "SECOND_FACTOR_FAILED"
                raise OlaAuthError(f"OLA rechazó el paso 2 (2FA): status={self._permanent_auth_failure}")

            self._on_login_success(data2)
            if self._ws:
                await self._ws.emit_event(
                    "ws-event",
                    {
                        "type": "user-login",
                        "origin": ".app-form-login",
                        "status": "LOGGED_IN",
                        "action": "user-status",
                    },
                )
                await self._ws.emit_event(
                    "ws-event", {"action": "login-close", "origin": "js"}
                )

    def _on_login_success(self, data: dict[str, Any]) -> None:
        self._logged_in = True
        self._last_check_ts = time.time()
        refresh = int(data.get("refresh") or 600)
        if refresh > 30:
            self._refresh_interval_s = refresh
        self._save_persisted_cookies()
        self._ensure_keepalive_loop()

    def _ensure_keepalive_loop(self) -> None:
        if self._keepalive_task is None or self._keepalive_task.done():
            self._keepalive_task = asyncio.create_task(self._keepalive_worker())

    async def _keepalive_worker(self) -> None:
        try:
            while self._logged_in and not self._permanent_auth_failure:
                await asyncio.sleep(max(60, self._refresh_interval_s - 30))
                if not self._logged_in:
                    break
                try:
                    await self.check_session("activity")
                except Exception:
                    break
        except asyncio.CancelledError:
            pass

    async def search_destinations(self, vertical: str, query: str) -> dict[str, Any]:
        """Consulta `inc-search` (`vertical` = 'hoteles' | 'aereos')."""
        await self._bootstrap_home_and_ws()
        if vertical == "hoteles":
            path, referer, field_name = "/buscar/hoteles", "/svs/hoteles", "des-hoteles"
        elif vertical == "aereos":
            path, referer, field_name = "/buscar/aereos", "/svs/aereos", "des-aereo"
        else:
            raise ValueError(f"Vertical inválida: {vertical}")

        res = await self.xhr_post(
            path,
            referer_path=referer,
            action="inc-search",
            auto=True,
            extra_fields=[("name", field_name), ("q", query)],
        )
        return res.payload

    async def fetch_hotels_html(
        self,
        *,
        dest_code: str | int,
        check_in: str,
        check_out: str,
        pax: str = "2",
        hotel_name: str = "",
        sort: str = "cheapest",
        max_pages: int = 1,
    ) -> str:
        """Busca hoteles (1 búsqueda a la vez) y devuelve el HTML de resultados.

        `sort="cheapest"` pide a OLA el orden "Menor precio" (`sf=PRC&st=ASC`) para que
        las primeras páginas sean las más baratas de TODO el inventario (no solo de la
        página 1). `max_pages` > 1 trae más páginas de 50 hoteles vía `pn`
        (50, 100, …); OLA reutiliza la búsqueda ya hecha y cada página extra tarda ~1,5 s.
        Devuelve el HTML de todas las páginas concatenado.
        """
        await self.ensure_logged_in()
        q = f"des={quote(str(dest_code))}&dte={quote(check_in)}.{quote(check_out)}&pax={quote(pax)}"
        if hotel_name.strip():
            q += f"&nme={quote(hotel_name.strip())}"
        if sort == "cheapest" or hotel_name.strip():
            q += "&sf=PRC&st=ASC"
        elif sort == "expensive":
            q += "&sf=PRC&st=DSC"
        search_path = f"/buscar/hoteles?{q}"
        max_pages = max(1, min(int(max_pages), HOTELS_MAX_PAGES_CAP))

        async with self._search_lock:
            # Shell inicial tal como navega el portal (e208 en el HAR)
            await self.xhr_post(search_path, referer_path="/svs/hoteles")
            # Panel de resultados (e215 en el HAR)
            res = await self.xhr_post(
                search_path,
                referer_path=search_path,
                target="ola-buscador-hoteles-resultado",
            )
            html = res.templates.get("ola-buscador-hoteles-resultado", "")
            if not html and ("app-html-login" in str(res.templates) or res.payload.get("data", {}).get("status") == "NONE"):
                # Sesión expirada en el servidor: re-autenticar una vez
                self._logged_in = False
                await self.ensure_logged_in()
                await self.xhr_post(search_path, referer_path="/svs/hoteles")
                res = await self.xhr_post(
                    search_path,
                    referer_path=search_path,
                    target="ola-buscador-hoteles-resultado",
                )
                html = res.templates.get("ola-buscador-hoteles-resultado", "")

            pages = [html] if html else []
            # Páginas siguientes: solo las que el paginador de OLA anuncia.
            available = {int(n) for n in re.findall(r"setParams\(\{pn:(\d+)\}\)", html)}
            page_size = HOTELS_PAGE_SIZE
            for page_idx in range(1, max_pages):
                pn = page_idx * page_size
                if pn not in available:
                    break
                page_path = f"{search_path}&pn={pn}"
                page_res = await self.xhr_post(
                    page_path,
                    referer_path=search_path,
                    target="ola-buscador-hoteles-resultado",
                )
                page_html = page_res.templates.get("ola-buscador-hoteles-resultado", "")
                if not page_html or '<div class="hotel">' not in page_html:
                    break
                pages.append(page_html)
            return "\n".join(pages)

    async def fetch_flights_html(
        self,
        *,
        orig_code: str | int,
        dest_code: str | int,
        departure_date: str,
        return_date: str | None,
        adults: int = 1,
        children: int = 0,
        infants: int = 0,
        cabin_code: str = "ECO",
        usd: bool = True,
        max_lazy_chunks: int = 10,
    ) -> list[str]:
        """Ejecuta una búsqueda de aéreos + lazy chunks y devuelve los fragmentos HTML."""
        await self.ensure_logged_in()
        parts: list[str] = []
        if not return_date:
            parts.append("tpo=OW")
        parts.append(f"des={quote(str(orig_code))}.{quote(str(dest_code))}")
        dte = f"{quote(departure_date)}.{quote(return_date)}" if return_date else quote(departure_date)
        parts.append(f"dte={dte}")
        parts.append(f"pax={adults}.{children}.{infants}")
        if cabin_code and cabin_code != "ECO":
            parts.append(f"cab={quote(cabin_code)}")
        if usd:
            parts.append("usd=1")

        search_path = f"/buscar/aereos?{'&'.join(parts)}"

        async with self._search_lock:
            await self.xhr_post(search_path, referer_path="/svs/aereos")
            res = await self.xhr_post(
                search_path,
                referer_path=search_path,
                target="ola-buscador-aereos-resultado",
            )
            first_html = res.templates.get("ola-buscador-aereos-resultado", "")
            if not first_html and res.payload.get("data", {}).get("status") == "NONE":
                self._logged_in = False
                await self.ensure_logged_in()
                await self.xhr_post(search_path, referer_path="/svs/aereos")
                res = await self.xhr_post(
                    search_path,
                    referer_path=search_path,
                    target="ola-buscador-aereos-resultado",
                )
                first_html = res.templates.get("ola-buscador-aereos-resultado", "")

            chunks: list[str] = [first_html] if first_html else []
            # Revisar si hay lazy chunks (#aereos-lazy-data)
            token_m = re.search(r'id="aereos-lazy-data"[^>]*data-token="([^"]+)"', first_html)
            total_m = re.search(r'id="aereos-lazy-data"[^>]*data-total="(\d+)"', first_html)
            offset_m = re.search(r'id="aereos-lazy-data"[^>]*data-offset="(\d+)"', first_html)
            batch_m = re.search(r'id="aereos-lazy-data"[^>]*data-batch-size="(\d+)"', first_html)
            if token_m and total_m:
                token = token_m.group(1)
                total = int(total_m.group(1))
                offset = int(offset_m.group(1)) if offset_m else 10
                batch = max(1, int(batch_m.group(1)) if batch_m else 10)
                max_lazy_chunks = max(0, min(int(max_lazy_chunks), FLIGHTS_MAX_LAZY_CHUNKS_CAP))
                needed = min(max_lazy_chunks, (max(0, total - offset) + batch - 1) // batch)
                for chunk_idx in range(needed):
                    lazy_res = await self.xhr_post(
                        search_path,
                        referer_path=search_path,
                        action="lazy-flight-chunk",
                        extra_fields=[("token", token), ("chunk", str(chunk_idx))],
                    )
                    chunk_html = str(lazy_res.payload.get("html") or "")
                    if not chunk_html:
                        break
                    chunks.append(chunk_html)

            return chunks

    async def close(self) -> None:
        if self._keepalive_task is not None:
            self._keepalive_task.cancel()
            self._keepalive_task = None
        if self._ws is not None:
            await self._ws.close()
            self._ws = None
        if self._http is not None:
            await self._http.aclose()
            self._http = None
