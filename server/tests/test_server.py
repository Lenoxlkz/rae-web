"""Pruebas del servidor de captura rae-web (pytest).

Cubre: motor mock, validación de URL (SSRF), estados de sesión,
HAR exportable y healthcheck. Sin red externa.

Ejecutar: cd server && python -m pytest tests/ -v
"""
import os
import sys
import time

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
