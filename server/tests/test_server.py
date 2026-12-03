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
