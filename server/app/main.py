"""rae-web · servidor de captura.

FastAPI que expone sesiones de captura de tráfico web usando:
  1. Obscura (Rust, ligero) vía CDP + Playwright como cliente de protocolo.
  2. Playwright + Chromium como respaldo.
  3. Motor mock para pruebas sin red.

Endpoints:
  GET  /                    -> estado del servidor y motores disponibles
  GET  /api/health          -> healthcheck
  POST /api/capture/start   -> {url, engine?, wait_ms?} -> {session_id}
  GET  /api/capture/{sid}   -> estado + llamadas capturadas (formato rae-web)
  POST /api/capture/{sid}/stop -> detiene la sesión
  GET  /api/capture/{sid}/har  -> descarga el HAR 1.2 de la sesión
"""
from __future__ import annotations

import os
import secrets
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from fastapi import FastAPI, HTTPException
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
    status: str = "starting"      # starting|live|done|error
    error: str | None = None
    calls: list[dict[str, Any]] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    har: dict[str, Any] | None = None

    def public(self, include_calls: bool = True) -> dict[str, Any]:
        out = {
            "session_id": self.session_id,
            "status": self.status,
            "url": self.url,
            "engine": self.engine,
            "calls_count": len(self.calls),
            "created_at": self.created_at,
            "error": self.error,
        }
        if include_calls:
            out["calls"] = self.calls
        return out


SESSIONS: dict[str, Session] = {}
LOCK = threading.Lock()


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
        self._seen: set[str] = set()

    def add(self, call: dict[str, Any]) -> None:
        with self._lock:
            if len(self._items) >= self._max or call["url"] in self._seen:
                return
            self._seen.add(call["url"])
            self._items.append(call)
            self._session.calls = list(self._items)  # snapshot visible al instante

    def snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._items)


class StartRequest(BaseModel):
    url: str
    engine: str = "auto"       # auto|obscura|playwright|mock
    wait_ms: int = 4000
    max_calls: int = 200


# ---------------------------------------------------------------------------
# Utilidades de seguridad
# ---------------------------------------------------------------------------

_PRIVATE_PREFIXES = ("127.", "10.", "192.168.", "169.254.", "0.0.0.0")

def _is_private_url(url: str) -> bool:
    import socket
    from urllib.parse import urlparse
    try:
        host = urlparse(url).hostname or ""
    except Exception:
        return True
    if host in ("localhost", "metadata.google.internal"):
        return True
    if host.startswith(_PRIVATE_PREFIXES) or host.startswith("172."):
        if host.startswith("172."):
            try:
                second = int(host.split(".")[1])
                if 16 <= second <= 31:
                    return True
            except ValueError:
                pass
        else:
            return True
    try:
        infos = socket.getaddrinfo(host, None)
    except Exception:
        return False
    for info in infos:
        ip = info[4][0]
        if ip.startswith(_PRIVATE_PREFIXES) or ip == "::1" or ip.startswith("fe80:"):
            return True
    return ip.startswith("169.254.") if infos else False


def check_target_url(url: str) -> None:
    if not url.lower().startswith(("http://", "https://")):
        raise HTTPException(400, "La URL debe empezar por http:// o https://")
    if not ALLOWED_PRIVATE and _is_private_url(url):
        raise HTTPException(400, "URLs de red privada/loopback no permitidas (configura RAE_ALLOW_PRIVATE=1 para desarrollo)")


# ---------------------------------------------------------------------------
# Capturadores
# ---------------------------------------------------------------------------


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


def _run_browser_capture(session: Session, wait_ms: int, max_calls: int,
                         launch: str) -> None:
    """Núcleo común de captura: obscura (CDP) o playwright (Chromium local).

    `launch` es "cdp" o "local". Las llamadas se publican en vivo vía
    _LiveCalls: cada poll las ve al instante, sin esperar al final.
    """
    from playwright.sync_api import sync_playwright

    live = _LiveCalls(session, max_calls)
    pending: dict[str, dict[str, Any]] = {}

    with sync_playwright() as p:
        if launch == "cdp":
            browser = p.chromium.connect_over_cdp(OBSCURA_WS, timeout=15000)
            context = browser.contexts[0] if browser.contexts else browser.new_context()
        else:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context()
        try:
            page = context.new_page()

            def on_request(req):
                call = _record_call(live, req)
                if call:
                    pending[req.url] = call

            def on_response(resp):
                _fill_response(pending.get(resp.url), resp)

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
                browser.close()
            except Exception:
                pass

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
        else:  # auto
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
    with LOCK:
        if len([s for s in SESSIONS.values() if s.status in ("starting", "live")]) >= MAX_SESSIONS:
            raise HTTPException(429, "Demasiadas sesiones activas; espera e reintenta.")
        sid = secrets.token_hex(8)
        engine = req.engine
        if engine not in ("auto", "obscura", "playwright", "mock"):
            raise HTTPException(400, "Motor inválido: usa auto|obscura|playwright|mock")
        session = Session(session_id=sid, url=req.url, engine=engine, status="starting")
        SESSIONS[sid] = session

    th = threading.Thread(target=_safe_run, args=(session, req.wait_ms, req.max_calls), daemon=True)
    th.start()
    return {"session_id": sid, "status": "starting", "engine": engine, "poll": f"/api/capture/{sid}"}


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
