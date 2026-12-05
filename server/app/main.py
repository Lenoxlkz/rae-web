"""rae-web · servidor de captura.

FastAPI que expone sesiones de captura de tráfico web usando:
  1. Obscura (Rust, ligero) vía CDP + Playwright como cliente de protocolo.
  2. Playwright + Chromium como respaldo.
  3. Chrome real con perfil persistente (cookies anti-bot guardadas por sitio).
  4. Motor interactivo: Chrome visible en la web vía WebSocket para que el
     usuario pase desafíos (Cloudflare Turnstile) con su propio clic.
  5. Motor mock para pruebas sin red.

Endpoints:
  GET  /                       -> estado del servidor y motores disponibles
  GET  /api/health             -> healthcheck
  POST /api/capture/start      -> {url, engine?, wait_ms?} -> {session_id}
  GET  /api/capture/{sid}      -> estado + llamadas capturadas (formato rae-web)
  POST /api/capture/{sid}/stop -> detiene la sesión
  GET  /api/capture/{sid}/har  -> descarga el HAR 1.2 de la sesión
  WS   /ws/capture/{sid}       -> screencast + input del motor interactivo
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import queue
import secrets
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

# ---------------------------------------------------------------------------
# Configuración
# ---------------------------------------------------------------------------

OBSCURA_WS = os.environ.get("RAE_OBSCURA_WS", "ws://127.0.0.1:9333/devtools/browser")
CAPTURE_TIMEOUT_S = float(os.environ.get("RAE_CAPTURE_TIMEOUT_S", "120"))
MAX_SESSIONS = int(os.environ.get("RAE_MAX_SESSIONS", "20"))
MAX_RESPONSE_BODY = int(os.environ.get("RAE_MAX_RESPONSE_BODY", str(64 * 1024)))
ALLOWED_PRIVATE = os.environ.get("RAE_ALLOW_PRIVATE", "0") == "1"
PROFILE_ROOT = os.environ.get("RAE_PROFILE_ROOT", "/tmp/rae-profiles")
INTERACTIVE_MAX_S = float(os.environ.get("RAE_INTERACTIVE_MAX_S", "420"))
INTERACTIVE_IDLE_S = float(os.environ.get("RAE_INTERACTIVE_IDLE_S", "150"))
INTERACTIVE_VIEWPORT = {"width": 520, "height": 780}

# Chrome lo más "normal" posible: sin --enable-automation (quita
# navigator.webdriver) y sin AutomationControlled. Un Chrome real (channel
# "chrome") aporta UA y userAgentData genuinos, clave para Turnstile.
# --no-sandbox: los contenedores (Render) corren como root y Chrome se niega
# a arrancar sin esta flag; en local como usuario normal es inocua.
# Gestión agresiva de recursos (regla del usuario: sin caché ni procesos de
# más): --disk-cache-size=1 y --media-cache-size=1 dejan la caché de disco
# casi deshabilitada (el perfil persistente SOLO guarda cookies/sesión,
# que es lo que interesa conservar), y el resto limita memoria/GPU.
CHROME_ARGS = [
    "--no-sandbox",
    "--disable-blink-features=AutomationControlled",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--mute-audio",
    "--disk-cache-size=1",
    "--media-cache-size=1",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-extensions",
    "--js-flags=--max-old-space-size=256",
]

# ---------------------------------------------------------------------------
# Gestor perezoso de Obscura (plan free de Render: 512 MB compartidos)
#
# Antes start.sh arrancaba Obscura SIEMPRE; con el motor interactivo, Obscura
# (~65-150 MB) + Chrome real (~350 MB) superaban los 512 MB y el contenedor
# moría con OOM (instance restarted) a mitad de sesión. Ahora Obscura se
# arranca bajo demanda y se APAGA mientras hay un navegador pesado vivo.
# ---------------------------------------------------------------------------

class _ObscuraManager:
    """Arranca/para Obscura según demanda, thread-safe."""

    def __init__(self):
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        self._ws = os.environ.get("RAE_OBSCURA_WS", "ws://127.0.0.1:9333/devtools/browser")
        # puerto derivado de la URL del WS: si algo ya escucha ahí (p. ej.
        # un obscura arrancado a mano en desarrollo), no se duplica.
        try:
            from urllib.parse import urlparse
            self._port = urlparse(self._ws).port or 9333
        except Exception:
            self._port = 9333

    def _running(self) -> bool:
        import urllib.request
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{self._port}/json/version", timeout=2)
            return True
        except Exception:
            return False

    def ensure(self) -> bool:
        """Garantiza que Obscura responde; devuelve False si no se puede."""
        with self._lock:
            if self._running():
                return True
            try:
                self._proc = subprocess.Popen(
                    ["obscura", "serve", "--port", str(self._port),
                     "--allow-private-network"],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except FileNotFoundError:
                return False  # binario no instalado (p. ej. dev local)
            for _ in range(30):
                if self._running():
                    return True
                time.sleep(0.5)
            return False

    def stop(self) -> None:
        """Apaga Obscura para liberar memoria (sesión interactiva activa)."""
        with self._lock:
            if self._proc:
                self._proc.terminate()
                try:
                    self._proc.wait(timeout=5)
                except Exception:
                    self._proc.kill()
                self._proc = None

    @property
    def ws(self) -> str:
        return self._ws


OBSCURA = _ObscuraManager()
# candado: solo UN navegador pesado (Chrome/interactivo) a la vez en el plan
# free; las capturas auto usan Obscura (ligero) y no necesitan este candado.
HEAVY_LOCK = threading.Lock()

app = FastAPI(title="rae-web capture server", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # endurecer en producción: origen de tu web
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Modelo de sesión
# ---------------------------------------------------------------------------

@dataclass
class Session:
    session_id: str
    url: str
    engine: str
    status: str = "starting"      # starting|live|error|done
    error: str | None = None
    calls: list[dict[str, Any]] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    har: dict[str, Any] | None = None
    # motor interactivo
    interactive: bool = False
    last_user_activity: float = 0.0   # último input del usuario (evita reaper)
    page: Any = None                  # playwright Page (solo interactivo)
    frames: "queue.Queue[bytes]" = field(default_factory=queue.Queue)  # screencast
    input_q: "queue.Queue[dict]" = field(default_factory=queue.Queue)  # input del usuario
    page_url: str = ""                # URL actual de la página (interactivo)
    frames_sent: int = 0              # frames servidos por el WebSocket
    warnings: list[str] = field(default_factory=list)  # avisos (p. ej. goto bloqueado)
    token: str = ""                   # secreto de sesión: lo exige el WS (S-3)

    def public(self, include_calls: bool = True) -> dict[str, Any]:
        out = {
            "session_id": self.session_id,
            "status": self.status,
            "url": self.url,
            "engine": self.engine,
            "interactive": self.interactive,
            "calls_count": len(self.calls),
            "created_at": self.created_at,
            "error": self.error,
            "page_url": self.page_url,
            "frames_sent": self.frames_sent,
            "warnings": list(self.warnings),
        }
        if include_calls:
            out["calls"] = self.calls
        return out


SESSIONS: dict[str, Session] = {}
LOCK = threading.Lock()
# sesiones interactivas activas: sid -> (event loop, task del screencast)
INTERACTIVE: dict[str, tuple[Any, Any]] = {}


class _LiveCalls:
    """Llamadas visibles en vivo, compartidas entre el hilo capturador y el API.

    Antes las llamadas solo se copiaban a session.calls al FINAL de la
    captura: mientras la sesión estaba "live" el poll devolvía siempre 0,
    y en la web parecía que no se capturaba nada (incidente "0 llamadas",
    2026-12-04). Ahora cada petición se publica en el momento en que ocurre.
    """

    def __init__(self, session: Session, max_calls: int):
        self._session = session
        self._lock = threading.Lock()
        self._max = max_calls
        self._items: list[dict[str, Any]] = []

    def add(self, call: dict[str, Any]) -> None:
        with self._lock:
            if len(self._items) >= self._max:
                return
            self._items.append(call)
            self._session.calls = list(self._items)  # snapshot visible al instante

    def snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._items)


class StartRequest(BaseModel):
    url: str
    engine: str = "auto"       # auto|obscura|playwright|interactive|mock
    wait_ms: int = 4000
    max_calls: int = 200


def _profile_dir(url: str) -> str:
    """Directorio de perfil de Chrome por sitio: guarda cookies anti-bot.

    Cloudflare entrega la cookie cf_clearance al pasar un challenge; con un
    perfil persistente por sitio, ese "pase" sobrevive entre capturas: el
    usuario pasa el Turnstile UNA vez y las siguientes capturas (también
    las automáticas con auto) entran sin desafío.
    """
    from urllib.parse import urlparse
    host = urlparse(url).hostname or "unknown"
    digest = hashlib.sha256(url.encode()).hexdigest()[:10]
    return os.path.join(PROFILE_ROOT, f"{host}-{digest}")


# ---------------------------------------------------------------------------
# Utilidades de seguridad
# ---------------------------------------------------------------------------

def _is_private_url(url: str) -> bool:
    """True si la URL apunta a una IP privada/loopback/reservada (anti-SSRF).

    S-2: la validación anterior comparaba prefijos de string y las direcciones
    IPv6 la saltaban (http://[::ffff:127.0.0.1]/ mapea a 127.0.0.1 pero no
    empieza por "127."). Ahora cada IP devuelta por getaddrinfo se interpreta
    con el módulo `ipaddress` de la stdlib, incluidos los equivalentes IPv4
    de direcciones IPv4-mapped (::ffff:a.b.c.d) y 6to4 (2002::/16).
    """
    import ipaddress
    import socket
    from urllib.parse import urlparse
    try:
        host = urlparse(url).hostname or ""
    except Exception:
        return True
    if host in ("localhost", "metadata.google.internal"):
        return True
    try:
        infos = socket.getaddrinfo(host, None)
    except Exception:
        return False
    for info in infos:
        raw = info[4][0].split("%", 1)[0]   # zona de enlace: fe80::1%eth0
        try:
            addr = ipaddress.ip_address(raw)
        except ValueError:
            return True   # algo no interpretable: cerrar la puerta
        candidates = [addr]
        if addr.version == 6:
            if addr.ipv4_mapped is not None:
                candidates.append(addr.ipv4_mapped)
            if addr.sixtofour is not None:
                candidates.append(addr.sixtofour)
        for a in candidates:
            if (a.is_private or a.is_loopback or a.is_link_local or
                    a.is_reserved or a.is_multicast or a.is_unspecified):
                return True
    return False


def check_target_url(url: str) -> None:
    if not url.lower().startswith(("http://", "https://")):
        raise HTTPException(400, "La URL debe empezar por http:// o https://")
    if not ALLOWED_PRIVATE and _is_private_url(url):
        raise HTTPException(400, "URLs de red privada/loopback no permitidas (configura RAE_ALLOW_PRIVATE=1 para desarrollo)")


# ---------------------------------------------------------------------------
# Capturadores
# ---------------------------------------------------------------------------

def _block_non_http(context) -> None:
    """S-1 (endurecimiento): aborta cualquier request de esquema no http/https.

    La validación de `goto` cubre la navegación pedida por el usuario, pero la
    página puede intentar redirigir a file://, chrome://, about:, data: o blob:
    por su cuenta. context.route intercepta TODAS las peticiones del contexto
    (navegación y subrecursos) antes de que salgan: se abortan si su esquema
    no es http/https. Así nada local puede cargarse ni llegar a la captura.

    NOTA: el handler es SÍNCRONO a propósito. Estamos dentro de sync_playwright:
    un handler `async def` nunca se ejecutaría (RuntimeWarning "was never
    awaited") y route.continue_() no se llamaría, colgando TODAS las peticiones
    del navegador. La API sync de Playwright exige handlers síncronos.
    """
    from urllib.parse import urlparse

    def _handler(route, request):
        try:
            scheme = urlparse(request.url).scheme.lower()
        except Exception:
            scheme = ""
        if scheme not in ("http", "https"):
            route.abort()
            return
        route.continue_()

    try:
        context.route("**/*", _handler)
    except Exception as e:
        print(f"[rae-web] no se pudo instalar el bloqueo de esquemas: {e}", flush=True)


def _record_call(live: "_LiveCalls", req) -> dict[str, Any] | None:
    """Filtra y registra una petición; devuelve la llamada creada (o None)."""
    rt = req.resource_type
    if rt not in ("xhr", "fetch", "document", "other"):
        return None
    call = {
        "id": str(uuid.uuid4())[:8],
        "method": req.method,
        "url": req.url,
        "status": None,
        "headers": dict(req.headers),
        "query": _query_of(req.url),
        "cookies": {},
        "requestBody": req.post_data,
        "requestBodyType": "json" if _looks_json(req.post_data) else ("raw" if req.post_data else None),
        "responseBody": None,
        "responseBodyType": None,
        "responseHeaders": {},
        "mimeType": None,
        "startedAt": time.time(),
        "durationMs": None,
        "source": source_tag(),
    }
    live.add(call)
    return call


def _fill_response(call: dict[str, Any] | None, resp) -> None:
    """Rellena status/cuerpo de la respuesta de una llamada registrada."""
    if not call:
        return
    call["status"] = resp.status
    call["mimeType"] = (resp.headers or {}).get("content-type", "")
    call["responseHeaders"] = dict(resp.headers)
    try:
        body = resp.text()
        if body and len(body) > MAX_RESPONSE_BODY:
            body = body[:MAX_RESPONSE_BODY]
        call["responseBody"] = body
        call["responseBodyType"] = "json" if _looks_json(body) else "raw"
    except Exception:
        pass


def _detect_block(session: Session) -> None:
    """Marca la sesión como bloqueada por un muro anti-bot (Cloudflare etc.).

    Señal: el documento principal llegó con 403/503 y el tráfico capturado
    son solo llamadas de challenge (cdn-cgi/challenge-platform o turnstile).
    Así la web puede explicarlo ("este sitio bloquea capturas") en lugar de
    mostrar "0 llamadas" sin más contexto.
    """
    calls = session.calls
    if not calls:
        return
    from urllib.parse import urlparse
    target_host = urlparse(session.url).hostname or ""
    doc = next((c for c in calls
                if c["method"] == "GET"
                and (urlparse(c["url"]).hostname or "") == target_host
                and urlparse(c["url"]).path in ("", "/")), None)
    challenge_traffic = any(
        "cdn-cgi/challenge-platform" in c["url"] or "challenges.cloudflare.com" in c["url"]
        for c in calls)
    real_api = any(
        "cdn-cgi" not in c["url"] and "challenge" not in c["url"]
        and urlparse(c["url"]).hostname == target_host
        and urlparse(c["url"]).path not in ("", "/")
        for c in calls)
    if doc and doc["status"] in (403, 503) and challenge_traffic and not real_api:
        session.status = "error"
        session.error = (
            "blocked: el sitio bloquea la captura con un muro anti-bot "
            "(Cloudflare). Prueba con otra URL, o abre la web en tu navegador, "
            "pasa el challenge y copia las peticiones como cURL."
        )


def _has_profile(url: str) -> bool:
    """True si ya existe un perfil persistente para este sitio.

    Eso significa que el usuario pasó el challenge interactivamente en su
    momento y las cookies (cf_clearance) siguen ahí: el motor auto puede
    usar Chrome con ese perfil y entrar sin muro.
    """
    profile = _profile_dir(url)
    return os.path.isdir(profile) and os.listdir(profile) != []


def _run_browser_capture(session: Session, wait_ms: int, max_calls: int,
                         launch: str) -> None:
    """Núcleo común de captura: obscura (CDP), chromium local o perfil Chrome.

    `launch` es "cdp", "local" o "profile". Las llamadas se publican en
    vivo vía _LiveCalls: cada poll las ve al instante, sin esperar al final.
    """
    from playwright.sync_api import sync_playwright

    live = _LiveCalls(session, max_calls)
    pending: dict[str, dict[str, Any]] = {}
    ctx = None
    heavy = False   # ¿esta captura usa un navegador pesado (Chrome)?

    if launch == "cdp" and not OBSCURA.ensure():
        raise RuntimeError("obscura no disponible")

    # liberar memoria del plan free: sin Obscura mientras viva un Chrome
    if launch in ("profile",):
        heavy = True
        OBSCURA.stop()
        HEAVY_LOCK.acquire()
    try:
        with sync_playwright() as p:
            if launch == "cdp":
                browser = p.chromium.connect_over_cdp(OBSCURA.ws, timeout=15000)
                context = browser.contexts[0] if browser.contexts else browser.new_context()
            elif launch == "profile":
                # Chrome con las cookies del usuario (challenge pasado antes)
                ctx, context = _new_chrome_page(p, session.url)
            else:
                browser = p.chromium.launch(headless=True)
                context = browser.new_context()
            try:
                page = context.pages[0] if ctx else context.new_page()

                # S-1: nada de esquemas no http/https (file:, chrome:, …)
                _block_non_http(context)

                def on_request(req):
                    call = _record_call(live, req)
                    if call:
                        # clave por identidad del Request: la URL colisiona con
                        # redirecciones (307->misma URL) y navegaciones repetidas
                        pending[id(req)] = call

                def on_response(resp):
                    _fill_response(pending.pop(id(resp.request), None), resp)

                page.on("request", on_request)
                page.on("response", on_response)

                try:
                    page.goto(session.url, wait_until="load", timeout=45000)
                except Exception:
                    pass  # timeout de navegación: conservamos lo capturado hasta ahora
                page.wait_for_timeout(wait_ms)
                try:
                    page.content()
                except Exception:
                    pass
            finally:
                try:
                    if ctx:
                        ctx.close()
                    else:
                        browser.close()
                except Exception:
                    pass
    finally:
        if heavy:
            HEAVY_LOCK.release()
    _detect_block(session)
    if session.status != "error":
        session.status = "done"
    session.finished_at = time.time()
    session.har = _har_of(session)


def capture_with_obscura(session: Session, wait_ms: int, max_calls: int) -> None:
    """Captura usando el CDP de Obscura con Playwright como cliente."""
    _run_browser_capture(session, wait_ms, max_calls, launch="cdp")


def capture_with_playwright(session: Session, wait_ms: int, max_calls: int) -> None:
    """Captura con Chromium local vía Playwright (respaldo)."""
    _run_browser_capture(session, wait_ms, max_calls, launch="local")


# ---------------------------------------------------------------------------
# Motor interactivo: Chrome visible en la web, el usuario pasa los challenges
# ---------------------------------------------------------------------------

# Frames del navegador embebido: el hilo capturador toma una captura cada
# FRAME_EVERY s y la pone en session.frames; el WebSocket la envía al cliente.
# (Se usó antes Page.startScreencast de CDP, pero solo emite al repintarse la
# página: en una página estática el usuario no veía nada. Screenshot periódico
# funciona siempre.)
FRAME_EVERY = 0.6


def _ensure_xvfb() -> bool:
    """Pantalla virtual para Chrome "headed" (RAE_INTERACTIVE_HEADED=1).

    Cloudflare Turnstile a veces entra en un bucle de recargas cuando el
    navegador reporta señales de headless, aunque el resto sea perfecto
    (Chrome real, UA genuina). Con Xvfb el Chrome es headed de verdad: para
    el sitio es un navegador con ventana. Es el equivalente, en el servidor,
    al fix conocido de los WebView de Android (UA completa + quitar la
    cabecera X-Requested-With que los delata).

    - Env no puesto (por defecto) -> False (headless, como siempre).
    - Env puesto y Xvfb instalado -> arranca Xvfb en :99 y devuelve True.
    - Env puesto sin Xvfb -> aviso y False (la sesión sigue en headless).
    """
    if os.environ.get("RAE_INTERACTIVE_HEADED", "0") != "1":
        return False
    if os.environ.get("DISPLAY"):
        return True   # ya hay pantalla (o el operador la puso a mano)
    if not shutil.which("Xvfb"):
        print("[rae-web] RAE_INTERACTIVE_HEADED=1 pero Xvfb no está instalado "
              "(apt-get install xvfb); sigo en headless", flush=True)
        return False
    try:
        subprocess.Popen(["Xvfb", ":99", "-screen", "0", "1280x1024x24",
                          "-nolisten", "tcp"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.8)   # dar tiempo al servidor X
        os.environ["DISPLAY"] = ":99"
        print("[rae-web] Chrome headed bajo Xvfb :99 (Turnstile no verá "
              "señales de headless)", flush=True)
        return True
    except Exception as e:
        print(f"[rae-web] no pude arrancar Xvfb ({e}); sigo en headless", flush=True)
        return False


def _new_chrome_page(p, url: str, viewport: dict | None = None):
    """Página de Chrome con perfil persistente del sitio.

    Se prefiere Chrome real (channel="chrome"): UA y userAgentData genuinos,
    clave para Cloudflare Turnstile. Si no está instalado, cae a Chromium
    con UA de Chrome estable (mejor que nada, no idéntico).
    """
    profile = _profile_dir(url)
    os.makedirs(profile, exist_ok=True)
    vp = viewport or INTERACTIVE_VIEWPORT
    headless = not _ensure_xvfb()
    try:
        ctx = p.chromium.launch_persistent_context(
            user_data_dir=profile,
            channel="chrome",
            headless=headless,
            args=CHROME_ARGS,
            viewport=vp,
        )
    except Exception:
        ctx = p.chromium.launch_persistent_context(
            user_data_dir=profile,
            headless=headless,
            args=CHROME_ARGS,
            viewport=vp,
            user_agent=REAL_CHROME_UA,
        )
    return ctx, ctx.pages[0] if ctx.pages else ctx.new_page()


REAL_CHROME_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/132.0.6834.83 Safari/537.36"
)


def capture_interactive_run(session: Session, wait_ms: int, max_calls: int) -> None:
    """Hilo del motor interactivo: navega, sirve screencast, procesa input.

    El input del usuario llega por WebSocket -> session.input_q, y ESTE hilo
    (el dueño de la conexión Playwright) lo aplica a la página: la API sync
    de Playwright no es thread-safe, así que solo este hilo la toca.

    La sesión permanece "live" mientras el usuario interactúe o el challenge
    esté pendiente; termina cuando el doc principal carga bien y hay
    inactividad, o al alcanzar INTERACTIVE_MAX_S.
    """
    from playwright.sync_api import sync_playwright

    live = _LiveCalls(session, max_calls)
    pending: dict[str, dict[str, Any]] = {}
    ctx = None

    def apply_input(msg: dict) -> None:
        page = session.page
        if page is None:
            return
        try:
            if msg["type"] == "click":
                page.mouse.click(msg["x"], msg["y"])
            elif msg["type"] == "scroll":
                page.mouse.wheel(0, msg.get("deltaY", 300))
            elif msg["type"] == "type":
                page.keyboard.insert_text(msg.get("text", ""))
            elif msg["type"] == "key":
                page.keyboard.press(msg.get("key", "Enter"))
            elif msg["type"] == "goto":
                # S-1: el input del usuario NO es de confianza: sin esto, un
                # goto a file:///etc/passwd leería archivos locales y los
                # expondría en la captura. Misma validación que /api/capture/start.
                try:
                    check_target_url(msg["url"])
                except HTTPException as e:
                    session.warnings = session.warnings + [
                        f"goto bloqueado a {msg.get('url')!r}: {e.detail}"]
                    return
                page.goto(msg["url"], wait_until="domcontentloaded", timeout=45000)
        except Exception:
            pass

    # plan free (512 MB): solo UN Chrome interactivo a la vez, y sin Obscura
    # consumiendo memoria mientras el usuario pasa el challenge.
    HEAVY_LOCK.acquire()
    OBSCURA.stop()
    try:
        with sync_playwright() as p:
            ctx, page = _new_chrome_page(p, session.url)
            session.page = page

            # S-1: nada de esquemas no http/https (file:, chrome:, …)
            _block_non_http(ctx)

            def on_request(req):
                call = _record_call(live, req)
                if call:
                    pending[id(req)] = call

            def on_response(resp):
                _fill_response(pending.pop(id(resp.request), None), resp)

            page.on("request", on_request)
            page.on("response", on_response)

            try:
                page.goto(session.url, wait_until="domcontentloaded", timeout=45000)
            except Exception:
                pass  # el challenge puede tardar; seguimos con el stream

            session.status = "live"

            # sesión CDP para capturar frames: Page.captureScreenshot es
            # inmediato (page.screenshot con timeout fallaba en el challenge)
            cdp = page.context.new_cdp_session(page)

            deadline = time.time() + INTERACTIVE_MAX_S
            idle_limit = max(wait_ms / 1000.0, 6.0)
            doc_since: float | None = None
            next_frame = 0.0
            while time.time() < deadline:
                # drenar input del usuario (no bloqueante)
                try:
                    while True:
                        msg = session.input_q.get_nowait()
                        apply_input(msg)
                except queue.Empty:
                    pass
                if session.status in ("done", "error"):
                    break                     # stop externo (endpoint /stop)
                now = time.time()
                if _doc_ok(session) and doc_since is None:
                    doc_since = now
                # doc OK + usuario un rato sin tocar => tenemos lo que necesitamos
                if doc_since is not None:
                    idle = now - (session.last_user_activity or doc_since)
                    if idle > idle_limit:
                        break
                # frame del navegador para el cliente (si toca y hay sitio)
                if now >= next_frame and session.frames.qsize() < 2:
                    try:
                        shot = cdp.send("Page.captureScreenshot",
                                        {"format": "jpeg", "quality": 55})
                        session.frames.put_nowait(base64.b64decode(shot["data"]))
                    except Exception:
                        pass
                    next_frame = now + FRAME_EVERY
                # URL actual de la página (barra del navegador embebido)
                if int(now * 2) % 2 == 0:   # ~cada segundo, no cada vuelta
                    try:
                        session.page_url = page.url
                    except Exception:
                        pass
                time.sleep(0.15)

            try:
                cdp.detach()
            except Exception:
                pass
            try:
                page.content()
            except Exception:
                pass
    except Exception as e:
        session.status = "error"
        session.error = f"interactive: {e}"
    finally:
        # CERRAR SIEMPRE: el perfil persistente guarda las cookies (cf_clearance)
        # en disco al cerrar; si el proceso muere, se pierden. Esto permite que
        # las capturas automáticas futuras del mismo sitio ya no vean el muro.
        try:
            if ctx:
                ctx.close()
        except Exception:
            pass
        # gestión agresiva: barrer cualquier proceso Chrome sobrante (a veces
        # quedan hijos zombie pese al ctx.close) para devolver los 512 MB.
        _kill_stray_browsers(exclude_engine="none")
        HEAVY_LOCK.release()

    _detect_block(session)
    if session.status not in ("error", "done"):
        session.status = "done"
    session.finished_at = time.time()
    session.har = _har_of(session)


def _doc_ok(session: Session) -> bool:
    """True si el documento principal ya llegó con estado 2xx.

    OJO: un 307/403 (challenge de Cloudflare) NO cuenta como éxito: la
    sesión interactiva debe seguir viva para que el usuario pase el muro.
    """
    from urllib.parse import urlparse
    target = urlparse(session.url).hostname or ""
    for c in session.calls:
        u = urlparse(c["url"])
        if (u.hostname or "") == target and u.path in ("", "/") \
                and isinstance(c.get("status"), int) and 200 <= c["status"] < 300:
            return True
    return False


def capture_with_mock(session: Session, wait_ms: int, max_calls: int) -> None:
    """Motor de prueba determinista: no navega a ningún sitio."""
    time.sleep(min(wait_ms, 1500) / 1000)
    session.calls = [
        {
            "id": "mock1", "method": "GET", "url": "https://api.mock.local/v1/products?limit=5",
            "status": 200, "headers": {"Authorization": "Bearer mock-token", "Accept": "application/json"},
            "query": {"limit": "5"}, "cookies": {},
            "requestBody": None, "requestBodyType": None,
            "responseBody": '{"items": [{"id": 1, "name": "Martillo"}, {"id": 2, "name": "Llave"}], "total": 2}',
            "responseBodyType": "json", "responseHeaders": {"content-type": "application/json"},
            "mimeType": "application/json", "startedAt": time.time(), "durationMs": 42, "source": "mock",
        },
        {
            "id": "mock2", "method": "GET", "url": "https://api.mock.local/v1/users/42",
            "status": 200, "headers": {"Authorization": "Bearer mock-token"},
            "query": {}, "cookies": {},
            "requestBody": None, "requestBodyType": None,
            "responseBody": '{"id": "42", "name": "Ana Tester", "role": "admin"}',
            "responseBodyType": "json", "responseHeaders": {"content-type": "application/json"},
            "mimeType": "application/json", "startedAt": time.time(), "durationMs": 18, "source": "mock",
        },
    ]
    session.status = "done"
    session.finished_at = time.time()
    session.har = _har_of(session)


def source_tag() -> str:
    return "obscura-cdp"


def _query_of(url: str) -> dict:
    from urllib.parse import urlparse, parse_qsl
    try:
        return {k: v for k, v in parse_qsl(urlparse(url).query)}
    except Exception:
        return {}


def _looks_json(text: str | None) -> bool:
    if not text:
        return False
    t = text.strip()
    return (t.startswith("{") and t.endswith("}")) or (t.startswith("[") and t.endswith("]"))


def _har_of(session: Session) -> dict:
    """Construye un HAR 1.2 a partir de las llamadas capturadas."""
    entries = []
    for c in session.calls:
        entries.append({
            "startedDateTime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(c.get("startedAt", time.time()))),
            "time": c.get("durationMs") or 0,
            "request": {
                "method": c["method"],
                "url": c["url"],
                "httpVersion": "HTTP/1.1",
                "headers": [{"name": k, "value": v} for k, v in (c.get("headers") or {}).items()],
                "queryString": [{"name": k, "value": v} for k, v in (c.get("query") or {}).items()],
                "cookies": [],
                "headersSize": -1,
                "bodySize": len(c.get("requestBody") or ""),
                "postData": ({"mimeType": "application/json", "text": c["requestBody"]}
                             if c.get("requestBody") else None),
            },
            "response": {
                "status": c.get("status") or 0,
                "statusText": "",
                "httpVersion": "HTTP/1.1",
                "headers": [{"name": k, "value": v} for k, v in (c.get("responseHeaders") or {}).items()],
                "cookies": [],
                "content": {"size": len(c.get("responseBody") or ""), "mimeType": c.get("mimeType") or "",
                            "text": c.get("responseBody") or ""},
                "redirectURL": "",
                "headersSize": -1,
                "bodySize": -1,
            },
            "cache": {},
            "timings": {"send": 1, "wait": c.get("durationMs") or 1, "receive": 1},
        })
    return {
        "log": {
            "version": "1.2",
            "creator": {"name": "rae-web capture server", "version": "1.0.0"},
            "entries": entries,
        }
    }


def run_capture(session: Session, wait_ms: int, max_calls: int) -> None:
    """Ejecuta la captura según el motor, en el hilo de la sesión."""
    engine = session.engine
    try:
        if engine == "mock":
            capture_with_mock(session, wait_ms, max_calls)
        elif engine == "obscura":
            capture_with_obscura(session, wait_ms, max_calls)
        elif engine == "playwright":
            capture_with_playwright(session, wait_ms, max_calls)
        elif engine == "interactive":
            capture_interactive_run(session, wait_ms, max_calls)
        else:  # auto
            # 1. ¿perfil del sitio con challenge ya pasado? -> Chrome con esas
            #    cookies entra directo, sin muro (cf_clearance persistida).
            if _has_profile(session.url):
                try:
                    session.engine = "auto+profile"
                    _run_browser_capture(session, wait_ms, max_calls, launch="profile")
                    return
                except Exception as e:
                    print(f"[rae-web] perfil falló ({e}); fallback a obscura", flush=True)
            try:
                capture_with_obscura(session, wait_ms, max_calls)
            except Exception as e:
                print(f"[rae-web] obscura falló ({e}); fallback a playwright", flush=True)
                try:
                    capture_with_playwright(session, wait_ms, max_calls)
                except Exception as e2:
                    session.status = "error"
                    session.error = f"obscura: {e} | playwright: {e2}"
            # Nota: si _detect_block marcó "blocked:" (muro anti-bot), no hay
            # excepción y no se reintenta con Chromium: el muro bloquea igual
            # al navegador completo; el error explica qué hacer al usuario.
    except HTTPException:
        raise
    except Exception as e:
        session.status = "error"
        session.error = str(e)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@app.get("/")
def root():
    return {
        "service": "rae-web capture server",
        "version": "1.0.0",
        "engines": ["auto", "obscura", "playwright", "mock"],
        "obscura_ws": OBSCURA_WS if os.environ.get("RAE_PUBLIC_INFO", "0") == "1" else "configured",
        "sessions_active": len([s for s in SESSIONS.values() if s.status in ("starting", "live")]),
        "docs": "/docs",
    }


@app.get("/api/health")
def health():
    return {"ok": True}


@app.post("/api/capture/start", response_model=None)
def start_capture(req: StartRequest):
    check_target_url(req.url)
    engine = req.engine
    if engine not in ("auto", "obscura", "playwright", "interactive", "mock"):
        raise HTTPException(400, "Motor inválido: usa auto|obscura|playwright|interactive|mock")

    # EXCLUSIÓN MUTUA DE MODOS: solo una sesión de navegación a la vez.
    # Motivo (512 MB del plan free): Obscura (~65-150 MB), Chromium (~250 MB)
    # y Chrome real (~350 MB) no caben juntos; además el usuario no debe
    # poder alternar Rápido/Interactivo a la vez "a ver cuál funciona".
    # Se devuelve el id de la sesión activa para que el frontend se conecte
    # a ella (reconexión tras recargar la página) en vez de dar un error seco.
    with LOCK:
        active = [s for s in SESSIONS.values() if s.status in ("starting", "live")]
        if active:
            cur = active[0]
            raise HTTPException(
                409,
                detail={
                    "message": "Ya hay una captura en curso en este servidor",
                    "session_id": cur.session_id,
                    "engine": cur.engine,
                    "interactive": cur.interactive or cur.engine == "interactive",
                },
            )
        if len(SESSIONS) >= MAX_SESSIONS:
            # recortar terminadas antiguas para no crecer sin límite
            done = sorted((s for s in SESSIONS.values() if s.status in ("done", "error")),
                          key=lambda s: s.finished_at or s.created_at)
            for s in done[:len(SESSIONS) - MAX_SESSIONS + 1]:
                SESSIONS.pop(s.session_id, None)
        sid = secrets.token_hex(8)
        stoken = secrets.token_hex(8)   # S-3: secreto para el WS del interactivo
        session = Session(session_id=sid, url=req.url, engine=engine,
                          status="starting", token=stoken)
        if engine == "interactive":
            session.interactive = True
        SESSIONS[sid] = session

    # limpieza agresiva ANTES de arrancar el motor elegido: nada de procesos
    # de navegador sobrantes interfiriendo (ver _kill_stray_browsers)
    _kill_stray_browsers(exclude_engine=engine)

    th = threading.Thread(target=_safe_run, args=(session, req.wait_ms, req.max_calls), daemon=True)
    th.start()
    # el token viaja UNA vez aquí: quien solo ve el 409 de "sesión en curso"
    # obtiene el sid pero NO puede conectarse al WS sin este secreto (S-3)
    return {"session_id": sid, "token": stoken, "status": "starting",
            "engine": engine, "poll": f"/api/capture/{sid}"}


def _kill_stray_browsers(exclude_engine: str) -> None:
    """Mata procesos de navegador SOLO nuestros, nunca ajenos.

    Regla del usuario: Obscura y Chromium son los métodos RÁPIDOS; Chrome
    real es SOLO del método interactivo. Ninguno puede pisar al otro.

    Identificación segura: nuestro Chrome interactivo SIEMPRE lleva
    --user-data-dir=<PROFILE_ROOT>/... en su línea de comando. Matar por
    patrón genérico "chrome" sería peligroso (p. ej. en desarrollo, el
    navegador del propio test E2E comparte host con el servidor).
    Obscura se gestiona por su Popen (OBSCURA.stop), sin ps.

    - 'interactive': antes de abrir Chrome -> matar Chrome nuestro previo.
    - otra cosa:     matar Chrome nuestro sobrante (el interactivo acabó).
    - 'none' (fin):  matar Chrome nuestro + Obscura.
    """
    if exclude_engine in ("none", "interactive"):
        OBSCURA.stop()
    try:
        out = subprocess.run(["ps", "-eo", "pid,args"], capture_output=True,
                             text=True, timeout=5).stdout
    except Exception:
        return
    marker = os.path.abspath(PROFILE_ROOT)
    for line in out.splitlines():
        if marker not in line or "ps -eo" in line:
            continue
        pid = line.strip().split()[0]
        try:
            os.kill(int(pid), 15)   # SIGTERM: cierre limpio (guarda perfil)
        except Exception:
            pass


def _safe_run(session: Session, wait_ms: int, max_calls: int):
    try:
        session.status = "live"
        run_capture(session, wait_ms, max_calls)
    except Exception as e:  # pragma: no cover
        session.status = "error"
        session.error = str(e)
    # El hilo puede morir sin que nadie lo note; el GET de la sesión se
    # asegura de que una sesión "live" sin actividad durante demasiado
    # tiempo se marque como error y no se quede colgada para siempre.


@app.get("/api/capture/{sid}")
def get_capture(sid: str):
    session = SESSIONS.get(sid)
    if not session:
        raise HTTPException(404, "Sesión no encontrada")
    # limpieza de sesiones viejas
    with LOCK:
        stale = [k for k, s in SESSIONS.items()
                 if s.finished_at and time.time() - s.finished_at > CAPTURE_TIMEOUT_S * 10]
        for k in stale:
            SESSIONS.pop(k, None)
        # reaper: sesión "live" sin terminar y sin actividad reciente => error.
        # Sin esto, una captura que muere a medias (p. ej. el hilo capturador
        # explota) queda "live" para siempre y el usuario ve 0 llamadas eternas.
        for k, s in SESSIONS.items():
            if s.status in ("starting", "live") and s.finished_at is None:
                age = time.time() - s.created_at
                if s.interactive:
                    # sesiones interactivas: viven mientras el usuario actúe
                    idle = time.time() - (s.last_user_activity or s.created_at)
                    if idle > INTERACTIVE_IDLE_S or age > INTERACTIVE_MAX_S * 2:
                        s.status = "error"
                        s.error = "timeout: sesión interactiva inactiva demasiado tiempo"
                        s.finished_at = time.time()
                    continue
                limit = CAPTURE_TIMEOUT_S + 120  # navegación + wait + margen
                if age > limit and not s.calls:
                    s.status = "error"
                    s.error = "timeout: la captura no produjo datos a tiempo"
                    s.finished_at = time.time()
                elif age > limit * 2:
                    s.status = "error"
                    s.error = "timeout: la captura excedió el tiempo máximo"
                    s.finished_at = time.time()
    return session.public()


@app.post("/api/capture/{sid}/stop")
def stop_capture(sid: str):
    session = SESSIONS.get(sid)
    if not session:
        raise HTTPException(404, "Sesión no encontrada")
    session.status = "done"
    session.finished_at = time.time()
    return session.public(include_calls=False)


# ---------------------------------------------------------------------------
# WebSocket del motor interactivo: frames del navegador + input del usuario
# ---------------------------------------------------------------------------

@app.websocket("/ws/capture/{sid}")
async def ws_capture(ws: WebSocket, sid: str):
    """Canal del navegador embebido.

    Servidor -> cliente:
      - frames JPEG (binario) del navegador
      - JSON de estado (texto) cada ~2 s: {status, page_url, calls_count,
        frames_sent, engine} — el frontend muestra la URL real, detecta
        el challenge y sabe que la sesión sigue viva sin tocar "Actualizar".
    Cliente -> servidor: JSON {type: "click"|"type"|"scroll"|"key"|"goto"}.

    El input se encola en session.input_q y el hilo capturador lo aplica a
    la página (la API sync de Playwright no es thread-safe: solo su hilo
    dueño la toca). Cada input marca actividad reciente del usuario.

    S-3: se exige ?token=<token de sesión> (el que devolvió /start). Sin él,
    conocer el session_id (p. ej. viendo el 409) no permite conectarse.
    """
    session = SESSIONS.get(sid)
    if not session or not session.interactive:
        await ws.close(code=4404)
        return
    if session.token and ws.query_params.get("token") != session.token:
        await ws.close(code=4403)
        return
    await ws.accept()

    # el hilo capturador aún puede estar arrancando el navegador
    for _ in range(100):
        if session.page is not None or session.status in ("done", "error"):
            break
        await asyncio.sleep(0.1)
    if session.page is None:
        await ws.close(code=4410)
        return

    import json as _json

    async def sender():
        """Manda frames + estado; termina cuando la sesión muere."""
        import queue as _q
        last_state = 0.0
        while True:
            try:
                frame = await asyncio.to_thread(session.frames.get, True, 0.5)
            except _q.Empty:
                frame = None
            if frame is not None:
                session.frames_sent += 1
                try:
                    await ws.send_bytes(frame)
                except Exception:
                    return
            now = time.time()
            # push de estado cada 2 s (URL actual, nº llamadas, vida)
            if now - last_state >= 2.0:
                last_state = now
                try:
                    await ws.send_text(_json.dumps({
                        "type": "state",
                        "status": session.status,
                        "page_url": session.page_url,
                        "calls_count": len(session.calls),
                        "frames_sent": session.frames_sent,
                        "engine": session.engine,
                    }))
                except Exception:
                    return
            if session.status in ("done", "error"):
                # último estado + cierre limpio para que el frontend sepa
                # que la sesión terminó (no depende solo del poll HTTP)
                try:
                    await ws.send_text(_json.dumps({
                        "type": "state", "status": session.status,
                        "page_url": session.page_url,
                        "calls_count": len(session.calls),
                        "frames_sent": session.frames_sent,
                        "engine": session.engine,
                    }))
                except Exception:
                    pass
                try:
                    await ws.close()
                except Exception:
                    pass
                return

    send_task = asyncio.create_task(sender())
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = _json.loads(raw)
            except Exception:
                continue
            if msg.get("type") not in ("click", "type", "scroll", "key", "goto"):
                continue
            session.last_user_activity = time.time()
            session.input_q.put_nowait(msg)
            if session.status in ("done", "error"):
                break
    except Exception:
        pass  # cliente desconectado
    finally:
        send_task.cancel()
        INTERACTIVE.pop(sid, None)


@app.get("/api/capture/{sid}/har")
def get_har(sid: str):
    session = SESSIONS.get(sid)
    if not session:
        raise HTTPException(404, "Sesión no encontrada")
    if not session.har:
        raise HTTPException(409, "La sesión aún no tiene datos; espera a que termine")
    return JSONResponse(session.har, headers={
        "Content-Disposition": f'attachment; filename="capture-{sid}.har"'
    })


@app.delete("/api/capture/{sid}")
def delete_capture(sid: str):
    with LOCK:
        if sid not in SESSIONS:
            raise HTTPException(404, "Sesión no encontrada")
        SESSIONS.pop(sid)
    return {"deleted": True}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)
