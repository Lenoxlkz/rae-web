#!/usr/bin/env python3
"""rae-web · servidor para PocketHost (Android, 100% biblioteca estándar).

PocketHost (https://github.com/Kehn-Marv/pockethost) ejecuta CPython embebido
en Android: NO hay compilador (pip solo instala wheels pure-Python) y NO se
pueden ejecutar binarios desde el almacenamiento de la app (regla W^X). Por
eso FastAPI/pydantic (pydantic-core compilado) y todos los navegadores
(Obscura, Chromium, Chrome) son imposibles ahí dentro.

Este servidor reduce rae-web a lo que SÍ funciona en el móvil:

- Sirve la misma interfaz web (docs/) y una API REST compatible con el
  frontend (mismos campos que el servidor FastAPI de server/app/main.py).
- Motor de captura "http" puro: descarga la página y sus assets con cabeceras
  reales de Chrome SIN navegador y SIN ejecutar JavaScript, desde la IP
  residencial/móvil del teléfono. Para muros por reputación de IP esto es
  justo lo que hace falta; para desafíos Cloudflare con JavaScript hay que
  inyectar cookies (cf_clearance) por POST /api/cookies.
- Rechaza el motor "interactive" con un error claro (no hay navegador).

Despliegue: ver docs/DEPLOY.md, sección "PocketHost". El manifiesto está en
pockethost.yaml (entrypoint: main.py, health: /api/health, volumen data).
"""
from __future__ import annotations

import argparse
import gzip
import html.parser
import json
import os
import re
import socket
import ssl
import sys
import threading
import time
import uuid
import zlib
from concurrent.futures import ThreadPoolExecutor
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

# ---------------------------------------------------------------------------
# Configuración
# ---------------------------------------------------------------------------

ROOT = Path(__file__).resolve().parent
DOCS_DIR = ROOT / "docs"
DATA_DIR = Path(os.environ.get("POCKETHOST_DATA_DIR") or (ROOT / "data"))
COOKIES_FILE = DATA_DIR / "site-cookies.json"

ALLOW_PRIVATE = os.environ.get("RAE_ALLOW_PRIVATE", "0") == "1"
MAX_SESSIONS = 20
MAX_CALLS = 500
MAX_ASSETS = int(os.environ.get("RAE_HTTP_MAX_ASSETS", "40"))
ASSET_THREADS = 8
FETCH_TIMEOUT = 15.0
SESSION_TTL_S = 3600

DEFAULT_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36")

BASE_HEADERS = {
    "User-Agent": DEFAULT_UA,
    "Accept": ("text/html,application/xhtml+xml,application/xml;q=0.9,"
               "image/avif,image/webp,image/apng,*/*;q=0.8"),
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    "Upgrade-Insecure-Requests": "1",
    "sec-ch-ua": '"Chromium";v="143", "Google Chrome";v="143", "Not?A_Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
}

# Cabeceras por tipo de recurso (sec-fetch-* + Accept reales de Chrome)
ASSET_PROFILE = {
    "script": ("script", "application/javascript,*/*;q=0.8"),
    "style": ("style", "text/css,*/*;q=0.1"),
    "image": ("image", "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"),
    "font": ("font", "*/*"),
    "other": ("fetch", "*/*"),
}


def log(msg: str) -> None:
    print(f"[rae-pocket] {msg}", flush=True)


# ---------------------------------------------------------------------------
# Almacén de sesiones (mismo formato que el servidor FastAPI)
# ---------------------------------------------------------------------------

class Session:
    def __init__(self, sid: str, url: str, engine: str):
        self.session_id = sid
        self.url = url
        self.engine = engine
        self.status = "starting"
        self.error: str | None = None
        self.calls: list[dict] = []
        self.lock = threading.Lock()
        self.created_at = time.time()
        self.finished_at: float | None = None

    def add_call(self, call: dict) -> None:
        with self.lock:
            if len(self.calls) < MAX_CALLS:
                self.calls.append(call)

    def public(self, include_calls: bool = True) -> dict:
        out = {
            "session_id": self.session_id,
            "status": self.status,
            "url": self.url,
            "engine": self.engine,
            "interactive": False,
            "calls_count": len(self.calls),
            "created_at": self.created_at,
            "error": self.error,
            "page_url": self.url,
            "frames_sent": 0,
        }
        if include_calls:
            out["calls"] = self.calls
        return out


SESSIONS: dict[str, Session] = {}
S_LOCK = threading.Lock()
COOKIES_LOCK = threading.Lock()


def get_session(sid: str) -> Session | None:
    with S_LOCK:
        return SESSIONS.get(sid)


# ---------------------------------------------------------------------------
# Validación de URLs (paridad con check_target_url del servidor FastAPI)
# ---------------------------------------------------------------------------

_PRIVATE_HOST = re.compile(
    r"^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[::1\]|.+\.local$)")


def is_private_url(url: str) -> bool:
    host = (urlparse.urlparse(url).hostname or "").lower()
    if not host:
        return True
    if _PRIVATE_HOST.match(host):
        return True
    try:  # IPs puras
        ip = socket.gethostbyname(host)
        if ip.startswith(("127.", "10.", "192.168.", "169.254.")) or \
                ip.startswith("172."):
            octets = [int(x) for x in ip.split(".")]
            if octets[0] == 172 and 16 <= octets[1] <= 31:
                return True
            if octets[0] in (10, 127) or (octets[0] == 192 and octets[1] == 168) \
                    or (octets[0] == 169 and octets[1] == 254):
                return True
    except Exception:
        pass
    return False


def check_target_url(url: str) -> str | None:
    """Devuelve un mensaje de error, o None si la URL es válida."""
    if not url.lower().startswith(("http://", "https://")):
        return "La URL debe empezar por http:// o https://"
    if not ALLOW_PRIVATE and is_private_url(url):
        return "URLs de red privada/loopback no permitidas"
    return None


# ---------------------------------------------------------------------------
# Cookies del sitio (persistidas en el volumen de PocketHost)
# ---------------------------------------------------------------------------

def load_site_cookies() -> dict:
    try:
        return json.loads(COOKIES_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_site_cookies(data: dict) -> None:
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        COOKIES_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except Exception as e:
        log(f"no se pudieron guardar cookies: {e}")


def cookies_for(host: str) -> tuple[list[dict], str]:
    """Cookies + UA configurados para el host (match por sufijo de dominio)."""
    data = load_site_cookies()
    for domain, entry in data.items():
        d = domain.lower().lstrip(".")
        if host == d or host.endswith("." + d):
            return entry.get("cookies", []), entry.get("user_agent") or DEFAULT_UA
    return [], DEFAULT_UA


def cookie_header(entry_cookies: list[dict], host: str, path: str = "/") -> str:
    parts = []
    for c in entry_cookies:
        cdomain = (c.get("domain") or "").lower().lstrip(".")
        cpath = c.get("path") or "/"
        if cdomain and not (host == cdomain or host.endswith("." + cdomain)):
            continue
        if not path.startswith(cpath):
            continue
        parts.append(f"{c['name']}={c['value']}")
    return "; ".join(parts)


# ---------------------------------------------------------------------------
# Motor de captura HTTP (stdlib puro)
# ---------------------------------------------------------------------------

class _RedirectRecorder(urlrequest.HTTPRedirectHandler):
    """Registra cada salto de redirección como llamada."""

    def __init__(self, session: Session):
        self._session = session

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self._session.add_call({
            "id": uuid.uuid4().hex[:8],
            "method": req.get_method().upper(),
            "url": req.full_url,
            "status": code,
            "resource_type": "document",
            "durationMs": None,
            "startedAt": time.time(),
        })
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class _AssetParser(html.parser.HTMLParser):
    """Extrae URLs de assets de la página (script/link/img/source)."""

    def __init__(self, base: str):
        super().__init__(convert_charrefs=True)
        self.base = base
        self.assets: list[tuple[str, str]] = []  # (tipo, url absoluta)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        kind = None
        src = None
        if tag == "script" and a.get("src"):
            kind, src = "script", a["src"]
        elif tag == "link" and a.get("href"):
            rel = (a.get("rel") or "").lower()
            kind = "style" if "stylesheet" in rel else "other"
            src = a["href"]
        elif tag == "img" and a.get("src"):
            kind, src = "image", a["src"]
        elif tag == "source" and a.get("src"):
            kind, src = "image", a["src"]
        if kind and src:
            absu = urlparse.urljoin(self.base, src)
            if absu.lower().startswith(("http://", "https://")):
                self.assets.append((kind, absu))


def _decode_body(raw: bytes, encoding: str) -> bytes:
    enc = (encoding or "").lower()
    try:
        if enc == "gzip":
            return gzip.decompress(raw)
        if enc == "deflate":
            return zlib.decompress(raw) or zlib.decompress(raw, -zlib.MAX_WBITS)
    except Exception:
        pass
    return raw


def _new_call(method: str, url: str, rtype: str, **extra) -> dict:
    call = {
        "id": uuid.uuid4().hex[:8],
        "method": method,
        "url": url,
        "status": None,
        "resource_type": rtype,
        "startedAt": time.time(),
        "durationMs": None,
    }
    call.update(extra)
    return call


def _fetch(session: Session, url: str, rtype: str, referer: str | None,
           ua: str, entry_cookies: list[dict]) -> tuple[bytes | None, str, str]:
    """Descarga un recurso y registra la llamada. Devuelve (cuerpo, tipo_mime, url_final)."""
    host = urlparse.urlparse(url).hostname or ""
    dest = urlparse.urlparse(url).path or "/"
    dest_kind, accept = ASSET_PROFILE.get(rtype, ASSET_PROFILE["other"])
    headers = dict(BASE_HEADERS)
    headers["User-Agent"] = ua
    headers["Accept"] = accept
    headers["Accept-Encoding"] = "gzip, deflate"
    headers["sec-fetch-dest"] = dest_kind
    headers["sec-fetch-mode"] = "no-cors" if rtype in ("script", "style", "image") else "cors"
    headers["sec-fetch-site"] = "same-origin" if referer and \
        urlparse.urlparse(referer).hostname == host else "cross-site"
    if referer:
        headers["Referer"] = referer
    jar = cookie_header(entry_cookies, host, dest)
    if jar:
        headers["Cookie"] = jar

    call = _new_call("GET", url, rtype)
    session.add_call(call)
    t0 = time.time()
    ctx = ssl.create_default_context()
    req = urlrequest.Request(url, headers=headers)
    try:
        with urlrequest.urlopen(req, timeout=FETCH_TIMEOUT, context=ctx) as resp:
            raw = resp.read(MAX_CALLS * 4096)  # límite duro por recurso (~2 MB)
            body = _decode_body(raw, resp.headers.get("Content-Encoding", ""))
            mime = resp.headers.get("Content-Type", "").split(";")[0]
            call["status"] = resp.status
            call["mimeType"] = mime
            call["durationMs"] = int((time.time() - t0) * 1000)
            call["final_url"] = resp.geturl()
            return body, mime, resp.geturl()
    except urlerror.HTTPError as e:
        call["status"] = e.code
        call["durationMs"] = int((time.time() - t0) * 1000)
        return None, "", url
    except Exception as e:
        call["status"] = None
        call["durationMs"] = int((time.time() - t0) * 1000)
        call["error"] = str(e)[:120]
        return None, "", url


def capture_http(session: Session) -> None:
    """Captura SIN navegador: documento + assets, con cookies inyectables."""
    session.status = "live"
    data = load_site_cookies()
    host = urlparse.urlparse(session.url).hostname or ""
    entry = data.get(host) or next((v for d, v in data.items()
                                    if host.endswith("." + d.lstrip("."))), {})
    ua = entry.get("user_agent") or DEFAULT_UA
    log(f"capturando {session.url} (motor http, UA {ua[:40]}...)")

    # documento principal (con redirecciones)
    doc, mime, final_url = _fetch(session, session.url, "document", None, ua,
                                  entry.get("cookies", []))
    if final_url:
        session.page_url = final_url
    if doc is None:
        session.status = "error"
        session.error = ("http: la página no respondió (revisa la URL; si el sitio "
                         "usa Cloudflare, inyecta cookies con POST /api/cookies)")
        session.finished_at = time.time()
        return
    if "html" not in (mime or "") and not doc.lstrip()[:1] == b"<":
        # no es HTML: no hay assets que extraer
        session.status = "done"
        session.finished_at = time.time()
        return

    # assets de la página, en paralelo
    parser = _AssetParser(final_url)
    try:
        parser.feed(doc.decode("utf-8", "replace"))
    except Exception:
        pass
    seen: set[str] = set()
    assets = []
    for kind, aurl in parser.assets:
        if aurl in seen or len(assets) >= MAX_ASSETS:
            continue
        seen.add(aurl)
        assets.append((kind, aurl))
    log(f"{len(assets)} assets detectados")
    with ThreadPoolExecutor(max_workers=ASSET_THREADS) as pool:
        futures = [pool.submit(_fetch, session, aurl, kind, final_url, ua,
                               entry.get("cookies", []))
                   for kind, aurl in assets]
        for f in futures:
            f.result()

    session.status = "done"
    session.finished_at = time.time()
    log(f"captura lista: {len(session.calls)} llamadas")


# ---------------------------------------------------------------------------
# Servidor HTTP (stdlib)
# ---------------------------------------------------------------------------

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css",
    ".js": "application/javascript",
    ".json": "application/json",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json",
    ".woff2": "font/woff2",
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "rae-web-pocket/1.0"

    # ---- utilidades de respuesta ----
    def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, obj, code: int = 200):
        self._send(code, json.dumps(obj).encode(), "application/json")

    def _read_body(self) -> dict:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > 1_000_000:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}

    def log_message(self, fmt, *args):  # log compacto
        log("%s %s" % (self.command, self.path))

    # ---- CORS preflight ----
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ---- estáticos ----
    def _static(self, path: str) -> None:
        if path == "/":
            path = "/index.html"
        file = (DOCS_DIR / path.lstrip("/")).resolve()
        if not str(file).startswith(str(DOCS_DIR)) or not file.is_file():
            self._json({"detail": "no encontrado"}, 404)
            return
        body = file.read_bytes()
        ctype = MIME.get(file.suffix, "application/octet-stream")
        cache = "no-cache" if file.name in ("index.html", "sw.js") else "max-age=3600"
        self._send(200, body, ctype, {"Cache-Control": cache})

    # ---- GET ----
    def do_GET(self):
        path = urlparse.urlparse(self.path).path
        if path in ("/", "/index.html", "/sw.js", "/manifest.json") or \
                path.startswith(("/js/", "/css/", "/icons/")):
            return self._static(path)
        if path == "/favicon.ico":
            return self._static("/icons/icon-192.png")
        if path == "/api/health":
            with S_LOCK:
                active = sum(1 for s in SESSIONS.values()
                             if s.status in ("starting", "live"))
            return self._json({"ok": True, "service": "rae-web-pocket",
                               "engines": ["http"], "sessions_active": active})
        if path.startswith("/api/cookies"):
            return self._get_cookies()
        m = re.match(r"^/api/capture/([0-9a-f]+)/?$", path)
        if m:
            return self._get_session(m.group(1))
        if re.match(r"^/api/capture/([0-9a-f]+)/har$", path):
            return self._json({"detail": "HAR no disponible en el servidor "
                                         "PocketHost (motor http sin navegador)"}, 501)
        if path.startswith("/ws/"):
            return self._json({"detail": "WebSocket no disponible en PocketHost: "
                                         "el modo interactivo requiere Chrome, que no "
                                         "existe en Android sin root. Usa el modo rápido."}, 501)
        self._json({"detail": "no encontrado"}, 404)

    # ---- POST ----
    def do_POST(self):
        path = urlparse.urlparse(self.path).path
        if path == "/api/capture/start":
            return self._start_capture()
        if path == "/api/cookies":
            return self._set_cookies()
        m = re.match(r"^/api/capture/([0-9a-f]+)/stop$", path)
        if m:
            s = get_session(m.group(1))
            if not s:
                return self._json({"detail": "Sesión no encontrada"}, 404)
            if s.status not in ("done", "error"):
                s.status = "done"
                s.finished_at = time.time()
            return self._json(s.public(include_calls=False))
        self._json({"detail": "no encontrado"}, 404)

    # ---- DELETE ----
    def do_DELETE(self):
        path = urlparse.urlparse(self.path).path
        m = re.match(r"^/api/capture/([0-9a-f]+)/?$", path)
        if m:
            with S_LOCK:
                SESSIONS.pop(m.group(1), None)
            return self._json({"deleted": True})
        m = re.match(r"^/api/cookies/([^/]+)$", path)
        if m:
            with COOKIES_LOCK:
                data = load_site_cookies()
                data.pop(m.group(1).lower(), None)
                save_site_cookies(data)
            return self._json({"deleted": True})
        self._json({"detail": "no encontrado"}, 404)

    # ---- endpoints de captura ----
    def _start_capture(self):
        body = self._read_body()
        url = (body.get("url") or "").strip()
        engine = (body.get("engine") or "auto").strip()
        if not url:
            return self._json({"detail": "Falta la URL"}, 400)
        if engine == "interactive":
            return self._json({"detail": {
                "message": ("El modo interactivo necesita Chrome, que no puede "
                            "ejecutarse en PocketHost (Android sin root). Usa el "
                            "modo rápido; para Cloudflare inyecta cookies con "
                            "POST /api/cookies.")}}, 400)
        err = check_target_url(url)
        if err:
            return self._json({"detail": err}, 400)
        with S_LOCK:
            active = [s for s in SESSIONS.values() if s.status in ("starting", "live")]
            if active:
                return self._json({"detail": {
                    "message": "Ya hay una captura en curso en este servidor",
                    "session_id": active[0].session_id}}, 409)
            # expirar sesiones viejas
            now = time.time()
            for sid in [k for k, s in SESSIONS.items()
                        if s.finished_at and now - s.finished_at > SESSION_TTL_S]:
                SESSIONS.pop(sid, None)
            sid = uuid.uuid4().hex[:16]
            session = Session(sid, url, "http")
            SESSIONS[sid] = session
        threading.Thread(target=self._run_capture, args=(session,),
                         daemon=True).start()
        self._json({"session_id": sid, "status": "starting", "engine": "http",
                    "poll": f"/api/capture/{sid}"})

    def _run_capture(self, session: Session):
        try:
            capture_http(session)
        except Exception as e:
            session.status = "error"
            session.error = f"http: {e}"
            session.finished_at = time.time()
            log(f"captura falló: {e}")

    def _get_session(self, sid: str):
        s = get_session(sid)
        if not s:
            return self._json({"detail": "Sesión no encontrada"}, 404)
        # reaper: capturas colgadas -> error (paridad con el servidor FastAPI)
        if s.status in ("starting", "live") and \
                time.time() - s.created_at > 120 and not s.calls:
            s.status = "error"
            s.error = "timeout: la captura no produjo datos a tiempo"
            s.finished_at = time.time()
        return self._json(s.public())

    # ---- endpoints de cookies ----
    def _get_cookies(self):
        data = load_site_cookies()
        out = {d: {"user_agent": v.get("user_agent"),
                   "cookies_count": len(v.get("cookies", []))}
               for d, v in data.items()}
        self._json({"domains": out, "path_hint": str(COOKIES_FILE)})

    def _set_cookies(self):
        body = self._read_body()
        domain = (body.get("domain") or "").strip().lower()
        cookies = body.get("cookies") or []
        if not domain or not isinstance(cookies, list) or not cookies:
            return self._json({"detail": "Se necesita {domain, cookies:[{name,value},...]} "
                                         "y al menos una cookie"}, 400)
        for c in cookies:
            if not isinstance(c, dict) or "name" not in c or "value" not in c:
                return self._json({"detail": "Cada cookie necesita name y value"}, 400)
        with COOKIES_LOCK:
            data = load_site_cookies()
            entry = data.get(domain, {})
            existing = {c["name"]: c for c in entry.get("cookies", [])
                        if isinstance(c, dict)}
            for c in cookies:
                existing[c["name"]] = {"name": c["name"], "value": c["value"],
                                       "domain": c.get("domain", domain),
                                       "path": c.get("path", "/"),
                                       "secure": bool(c.get("secure", True))}
            data[domain] = {"user_agent": body.get("user_agent") or
                            entry.get("user_agent"),
                            "cookies": list(existing.values())}
            save_site_cookies(data)
        self._json({"ok": True, "domain": domain,
                    "cookies_count": len(data[domain]["cookies"]),
                    "user_agent": data[domain]["user_agent"]})


def main() -> None:
    ap = argparse.ArgumentParser(description="rae-web · servidor PocketHost")
    ap.add_argument("--log-level", default="info")  # PocketHost lo añade; ignorado
    ap.parse_args()

    port = int(os.environ.get("PORT") or 8100)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not DOCS_DIR.is_dir():
        log(f"AVISO: no encuentro la carpeta de la web en {DOCS_DIR}")
    # Escuchar solo en loopback: el gateway de PocketHost (TLS + token) es la
    # única puerta a la LAN. Con 0.0.0.0 el servidor quedaría expuesto en la
    # red Wi-Fi sin token (bypass del gateway). RAE_BIND permite cambiarlo
    # solo si alguien reutiliza este main.py fuera de PocketHost.
    host = os.environ.get("RAE_BIND", "127.0.0.1")
    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    log(f"rae-web (PocketHost, stdlib) en http://{host}:{port} · datos: {DATA_DIR}")
    log("motor de captura: http (sin navegador · la IP es la de este móvil)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
