"""Pruebas del servidor de captura rae-web (pytest).

Cubre: motor mock, validación de URL (SSRF), estados de sesión,
HAR exportable y healthcheck. Sin red externa.

Ejecutar: cd server && python -m pytest tests/ -v
"""
import os
import sys
import time

import pytest
from starlette.websockets import WebSocketDisconnect

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app, SESSIONS, Session  # noqa: E402

client = TestClient(app)


def _start(url="https://example.com", engine="mock", **kw):
    body = {"url": url, "engine": engine, "wait_ms": 50, **kw}
    r = client.post("/api/capture/start", json=body)
    assert r.status_code == 200, r.text
    return r.json()["session_id"]


def _wait_done(sid, timeout=10):
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"/api/capture/{sid}")
        data = r.json()
        if data["status"] in ("done", "error"):
            return data
        time.sleep(0.1)
    raise TimeoutError(f"sesión {sid} no terminó")


# ---------------------------------------------------------------- health

def test_health():
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True}


def test_root_info():
    r = client.get("/")
    assert r.status_code == 200
    data = r.json()
    assert data["service"] == "rae-web capture server"
    assert "obscura" in data["engines"]
    assert "mock" in data["engines"]


# ---------------------------------------------------------------- mock engine

def test_mock_capture_full_flow():
    sid = _start()
    data = _wait_done(sid)
    assert data["status"] == "done"
    assert data["calls_count"] == 2
    urls = [c["url"] for c in data["calls"]]
    assert any("/v1/products" in u for u in urls)
    assert any("/v1/users/42" in u for u in urls)
    # estructura de llamada compatible con rae-web frontend
    c0 = data["calls"][0]
    for field in ("method", "url", "status", "headers", "query",
                  "requestBody", "responseBody", "mimeType"):
        assert field in c0


def test_har_export():
    sid = _start()
    _wait_done(sid)
    r = client.get(f"/api/capture/{sid}/har")
    assert r.status_code == 200
    har = r.json()
    assert har["log"]["version"] == "1.2"
    assert len(har["log"]["entries"]) == 2
    entry = har["log"]["entries"][0]
    assert entry["request"]["method"] == "GET"
    assert entry["response"]["content"]["text"]


# ---------------------------------------------------------------- seguridad

def test_reject_private_url():
    for url in ("http://127.0.0.1/x", "http://localhost/x",
                "http://192.168.1.1/x", "http://10.0.0.1/x",
                "http://172.16.0.1/x", "http://169.254.169.254/latest/meta-data/",
                "ftp://example.com/x"):
        r = client.post("/api/capture/start", json={"url": url, "engine": "mock"})
        assert r.status_code == 400, f"{url} debería rechazarse: {r.text}"


def test_allow_private_when_enabled():
    os.environ["RAE_ALLOW_PRIVATE"] = "1"
    try:
        # reimportar config no es trivial; la comprobación se hace en runtime
        import importlib
        import app.main as m
        was = m.ALLOWED_PRIVATE
        m.ALLOWED_PRIVATE = True
        r = client.post("/api/capture/start", json={"url": "http://127.0.0.1:8901/", "engine": "mock"})
        assert r.status_code == 200, r.text
        m.ALLOWED_PRIVATE = was
        sid = r.json()["session_id"]
        _wait_done(sid)
    finally:
        os.environ["RAE_ALLOW_PRIVATE"] = "0"


def test_invalid_engine():
    r = client.post("/api/capture/start", json={"url": "https://example.com", "engine": "navegador-magico"})
    assert r.status_code == 400


def test_missing_session_404():
    assert client.get("/api/capture/no-existe").status_code == 404
    assert client.get("/api/capture/no-existe/har").status_code == 404


def test_stop_and_delete():
    sid = _start()
    r = client.post(f"/api/capture/{sid}/stop")
    assert r.status_code == 200
    r = client.delete(f"/api/capture/{sid}")
    assert r.status_code == 200
    assert client.get(f"/api/capture/{sid}").status_code == 404


def test_har_before_done_conflict():
    # sesión que nunca corre (stop inmediato) => sin HAR
    sid = _start()
    client.post(f"/api/capture/{sid}/stop")
    # el mock puede haber terminado ya; aceptar 200 o 409
    r = client.get(f"/api/capture/{sid}/har")
    assert r.status_code in (200, 409)


# ---------------------------------------------------------------- live streaming

def test_live_streaming_calls_visible_before_done():
    """Las llamadas deben verse MIENTRAS la sesión está live (bug '0 llamadas').

    Regresión del incidente 2026-12-04: antes las llamadas solo se copiaban
    a session.calls al final, y el poll devolvía 0 durante toda la captura.
    """
    import threading
    from app.main import Session, _LiveCalls

    s = Session(session_id="live1", url="https://example.com", engine="mock")
    live = _LiveCalls(s, max_calls=10)
    assert s.calls == []
    live.add({"id": "a", "method": "GET", "url": "https://example.com/api/1",
              "status": None})
    # visible al instante, sin esperar a que la sesión termine
    assert s.calls_count if hasattr(s, "calls_count") else True
    assert len(s.calls) == 1
    assert s.calls[0]["url"] == "https://example.com/api/1"
    # SIN dedupe por URL: los reintentos del challenge de Cloudflare (misma
    # URL repetida) deben verse como llamadas separadas en la captura.
    live.add({"id": "b", "method": "GET", "url": "https://example.com/api/1",
              "status": None})
    assert len(live.snapshot()) == 2
    # tope de max_calls
    for i in range(15):
        live.add({"id": f"c{i}", "method": "GET",
                  "url": f"https://example.com/api/x{i}", "status": None})
    assert len(live.snapshot()) == 10


def test_antibot_detection():
    """403 en el documento + solo tráfico de challenge => error 'blocked:'."""
    from app.main import Session, _detect_block

    s = Session(session_id="cf1", url="https://sitiobloqueado.com/", engine="auto")
    s.calls = [
        {"method": "GET", "url": "https://sitiobloqueado.com/", "status": 403},
        {"method": "POST", "url": "https://sitiobloqueado.com/cdn-cgi/challenge-platform/h/g/fo/1", "status": 200},
        {"method": "GET", "url": "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/av0/rch/x", "status": 200},
    ]
    _detect_block(s)
    assert s.status == "error"
    assert "blocked:" in (s.error or "")

    # caso negativo: 403 pero con API real capturada (no es un muro que nos bloquee todo)
    s2 = Session(session_id="cf2", url="https://sitiolibre.com/", engine="auto")
    s2.calls = [
        {"method": "GET", "url": "https://sitiolibre.com/", "status": 403},
        {"method": "GET", "url": "https://sitiolibre.com/wp-api/api/lists?page=1", "status": 200},
    ]
    _detect_block(s2)
    assert s2.status != "error"

    # caso negativo: documento 200 normal
    s3 = Session(session_id="cf3", url="https://sitionormal.com/", engine="auto")
    s3.calls = [
        {"method": "GET", "url": "https://sitionormal.com/", "status": 200},
        {"method": "GET", "url": "https://sitionormal.com/api/v1/items", "status": 200},
    ]
    _detect_block(s3)
    assert s3.status != "error"


def test_reaper_marks_stuck_sessions():
    """Sesión 'live' sin datos y demasiado vieja => error con explicación."""
    import time as _t
    from app.main import Session, SESSIONS as S, app as _app

    sid = "stuck-1"
    S[sid] = Session(session_id=sid, url="https://example.com/", engine="auto",
                     status="live")
    S[sid].created_at = _t.time() - 10000  # muy vieja
    r = client.get(f"/api/capture/{sid}")
    data = r.json()
    assert data["status"] == "error"
    assert "timeout" in (data["error"] or "")
    del S[sid]


def test_mode_exclusion_409():
    """Exclusión mutua de modos: solo una sesión de navegación a la vez.

    Si hay una sesión activa, /start responde 409 con el id de la sesión en
    curso para que el frontend la adopte (reconexión) en vez de crear otra.
    """
    from app.main import SESSIONS, Session
    # inyectar sesión interactiva "live" (como si otro cliente la tuviera)
    SESSIONS["testsid"] = Session(session_id="testsid", url="https://example.com",
                                  engine="interactive", status="live")
    try:
        r = client.post("/api/capture/start",
                        json={"url": "https://example.com", "engine": "auto"})
        assert r.status_code == 409
        d = r.json()["detail"]
        assert d["session_id"] == "testsid"
        # el flag interactive se deriva del engine aunque el campo falte
        assert d["interactive"] is True
        assert d["engine"] == "interactive"
    finally:
        SESSIONS.pop("testsid", None)


# ---------------------------------------------------------------- S-1: goto

def test_ws_goto_file_blocked(monkeypatch):
    """S-1: goto a file:///etc/passwd por el WS NO navega ni captura file://.

    Regresión del PoC del juez: antes apply_input llamaba page.goto(msg["url"])
    sin validar; un atacante con el sid podía leer archivos locales y verlos
    en GET /api/capture/{sid} y /har. Ahora:
      - el goto pasa por check_target_url (esquema + SSRF) y se descarta;
      - context.route aborta cualquier request no http/https.

    Este test levanta una sesión interactiva REAL (hilo capturador con
    _new_chrome_page parcheado), envía el goto por el WebSocket y comprueba
    que nunca llega a page.goto, que no hay llamadas file:// en la sesión y
    que page_url sigue siendo https.
    """
    import threading
    import app.main as m

    gotos = []       # URLs que llegaron a page.goto
    handlers = []    # interceptadores instalados con context.route

    class FakeRoute:
        def __init__(self, url):
            self.url, self.aborted, self.continued = url, False, False

        async def abort(self):
            self.aborted = True

        async def continue_(self):
            self.continued = True

    class FakeRequest:
        def __init__(self, url):
            self.url = url

    class FakeContext:
        def route(self, pattern, handler):
            handlers.append(handler)

        def new_cdp_session(self, page):
            class Cdp:
                def send(self, *a, **kw):
                    return {"data": ""}

                def detach(self):
                    pass
            return Cdp()

        def close(self):
            pass

    class FakePage:
        url = "https://example.com/"

        def goto(self, url, **kw):
            gotos.append(url)

        def on(self, *a, **kw):
            pass

        def content(self):
            return "<html></html>"

    fake_ctx = FakeContext()
    fake_page = FakePage()
    fake_page.context = fake_ctx   # page.context.new_cdp_session(page)

    def fake_new_chrome_page(p, url, viewport=None):
        return fake_ctx, fake_page

    monkeypatch.setattr(m, "_new_chrome_page", fake_new_chrome_page)
    orig_max = m.INTERACTIVE_MAX_S
    m.INTERACTIVE_MAX_S = 8.0     # margen para el intercambio por WS
    try:
        r = client.post("/api/capture/start",
                        json={"url": "https://example.com",
                              "engine": "interactive", "wait_ms": 50})
        assert r.status_code == 200, r.text
        sid = r.json()["session_id"]
        stoken = r.json()["token"]   # S-3: el start devuelve el token del WS

        # esperar a que el hilo interactivo tenga el "navegador" listo
        deadline = time.time() + 10
        while time.time() < deadline and m.SESSIONS[sid].page is None:
            time.sleep(0.05)
        assert m.SESSIONS[sid].page is not None, "el navegador no arrancó"
        assert handlers, "context.route (bloqueo de esquemas) no se instaló"

        with client.websocket_connect(f"/ws/capture/{sid}?token={stoken}") as ws:
            ws.send_text('{"type": "goto", "url": "file:///etc/passwd"}')
            # dar tiempo al hilo capturador a drenar la cola y aplicar el input
            deadline = time.time() + 5
            s = m.SESSIONS[sid]
            while time.time() < deadline and not s.warnings:
                time.sleep(0.1)
            assert any("file:///etc/passwd" in w for w in s.warnings), s.warnings

        s = m.SESSIONS[sid]
        # el goto a file:// NUNCA llegó al navegador
        assert "file:///etc/passwd" not in gotos, gotos
        # la sesión no contiene ninguna llamada a file://
        assert not any(c.get("url", "").startswith("file:") for c in s.calls)
        # page_url sigue en https (no cambió a file:)
        assert not (s.page_url or "").startswith("file:")
        # el HAR tampoco puede contener entradas file://
        # (sin llamadas => sin entradas file:// garantizado arriba)

        # limpieza: parar la sesión y esperar a que el hilo termine
        client.post(f"/api/capture/{sid}/stop")
        deadline = time.time() + 10
        while time.time() < deadline and m.SESSIONS[sid].finished_at is None:
            time.sleep(0.1)
        client.delete(f"/api/capture/{sid}")
    finally:
        m.INTERACTIVE_MAX_S = orig_max


def test_block_non_http_aborts_local_schemes():
    """S-1: el interceptador de esquemas aborta file:// y deja pasar https."""
    import asyncio
    import app.main as m

    class FakeRoute:
        """Espejo del API sync de Playwright: handlers SÍNCRONOS (un handler
        async en sync_playwright nunca se ejecutaría — ver _block_non_http)."""
        def __init__(self, url):
            self.url, self.aborted, self.continued = url, False, False

        def abort(self):
            self.aborted = True

        def continue_(self):
            self.continued = True

    class FakeRequest:
        def __init__(self, url):
            self.url = url

    handlers = []

    class FakeContext:
        def route(self, pattern, handler):
            handlers.append(handler)

    m._block_non_http(FakeContext())
    assert handlers, "context.route no se instaló"

    for url, want_abort in [
        ("file:///etc/passwd", True),
        ("chrome://settings", True),
        ("about:blank", True),
        ("data:text/html,<h1>x</h1>", True),
        ("blob:https://a.com/x", True),
        ("http://example.com/", False),
        ("https://example.com/", False),
    ]:
        r = FakeRoute(url)
        handlers[0](r, FakeRequest(url))   # síncrono, como sync_playwright
        assert r.aborted is want_abort, f"{url} abort={r.aborted}"
        assert r.continued is (not want_abort), f"{url} continued={r.continued}"


# ---------------------------------------------------------------- S-2: SSRF IPv6

@pytest.mark.parametrize("url", [
    # IPv6 del PoC del juez: todas deben rechazarse (400)
    "http://[::ffff:127.0.0.1]/",            # IPv4-mapped loopback
    "http://[::ffff:169.254.169.254]/",      # IPv4-mapped metadata
    "http://[::ffff:10.0.0.1]/",             # IPv4-mapped privada
    "http://[::ffff:192.168.1.1]/",          # IPv4-mapped privada
    "http://[fd12::1]/",                     # unique-local (fc00::/7)
    "http://[2002:7f00:1::]/",               # 6to4 de 127.0.0.1
    # regresión: los casos IPv4/hostname que ya se bloqueaban
    "http://localhost/x",
    "http://127.0.0.1/x",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/x",
    "http://192.168.1.1/x",
    "http://172.16.0.1/x",
    "http://172.31.255.255/x",
    "http://[::1]/x",
    "http://[fe80::1]/x",
    # esquemas no http/https
    "file:///etc/passwd",
    "gopher://127.0.0.1:6379/_x",
])
def test_reject_private_or_non_http_url(url):
    r = client.post("/api/capture/start", json={"url": url, "engine": "mock"})
    assert r.status_code == 400, f"{url} debería rechazarse: {r.text}"


def test_public_url_still_accepted():
    r = client.post("/api/capture/start",
                    json={"url": "https://example.com", "engine": "mock"})
    assert r.status_code == 200, r.text
    _wait_done(r.json()["session_id"])   # no dejar sesiones activas para los demás tests


def test_is_private_url_ipv6_mapped():
    """S-2: unitario de _is_private_url con equivalentes IPv6."""
    from app.main import _is_private_url
    for url in ("http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/",
                "http://[fd12::1]/", "http://[::1]/", "http://[fe80::1]/",
                "http://[2002:7f00:1::]/"):
        assert _is_private_url(url), f"{url} debe ser privada"
    assert not _is_private_url("https://example.com/")


# ---------------------------------------------------------------- S-3: token WS

def test_ws_requires_token():
    """S-3: el WS interactivo exige ?token=; sin él o erróneo cierra 4403.

    El 409 sigue devolviendo session_id (reconexión del owner), pero quien
    solo tenga el sid no puede conectarse al WS ni inyectar input.
    """
    from app.main import SESSIONS, Session
    s = Session(session_id="tok-sid", url="https://example.com",
                engine="interactive", token="secreto123")
    s.interactive = True
    s.status = "live"
    s.page = object()   # navegador "listo" para no esperar
    SESSIONS["tok-sid"] = s
    try:
        # (b) sin token → rechazo
        with pytest.raises(WebSocketDisconnect) as ei:
            with client.websocket_connect("/ws/capture/tok-sid"):
                pass
        assert ei.value.code == 4403
        # token incorrecto → rechazo
        with pytest.raises(WebSocketDisconnect) as ei:
            with client.websocket_connect("/ws/capture/tok-sid?token=malo"):
                pass
        assert ei.value.code == 4403
        # (c) token correcto → conecta (salimos enseguida: basta que acepte)
        with client.websocket_connect("/ws/capture/tok-sid?token=secreto123") as ws:
            ws.send_text('{"type": "click", "x": 1, "y": 1}')
            # el input quedó encolado en la sesión
            msg = s.input_q.get(timeout=2)
            assert msg["type"] == "click"
    finally:
        SESSIONS.pop("tok-sid", None)


def test_start_returns_token():
    """S-3: la respuesta de /start incluye el token de sesión."""
    # esperar a que no quede ninguna sesión activa (exclusión mutua de modos)
    deadline = time.time() + 15
    while time.time() < deadline:
        if not any(s.status in ("starting", "live") for s in SESSIONS.values()):
            break
        time.sleep(0.2)
    r = client.post("/api/capture/start",
                    json={"url": "https://example.com", "engine": "mock",
                          "wait_ms": 50})
    assert r.status_code == 200
    data = r.json()
    assert data["session_id"]
    assert data["token"], "el start debe devolver el token del WS"
    _wait_done(data["session_id"])
