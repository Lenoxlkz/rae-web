"""E2E del soporte de token PocketHost (URL#token) en la UI de rae-web.

Verifica el flujo completo que usará el usuario con el gateway LAN de
PocketHost, donde TODA petición debe llevar X-PocketHost-Token:

 1. Servidor de eco en :8931 que exige el token como el gateway real
    (401 sin cabecera, 200 con X-PocketHost-Token o Basic; el token se
    loguea para verificar que la UI lo manda en cada llamada).
 2. Cargar la UI real (docs/) desde :8930.
 3. Escribir http://127.0.0.1:8931#test-token-123 en el campo servidor:
    el hint de PocketHost debe aparecer (por el #).
 4. Escribir sin #: el hint debe desaparecer.
 5. Con URL#token: iniciar captura -> el servidor de eco debe recibir
    /api/health y /api/capture/start CON la cabecera correcta.
 6. Poll manual -> /api/capture/<id> también con cabecera.
 7. Persistencia: recargar la página -> el campo conserva URL#token y
    el hint vuelve a mostrarse.

Nota: el servidor de eco habla HTTP (no TLS); en LAN real PocketHost
sirve HTTPS con cert autofirmado -> el navegador mostrará la pantalla
de "avanzar bajo tu responsabilidad" una vez. Eso no se puede probar
aquí, se documenta en DEPLOY.md.
"""
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

UI_PORT = 8930
ECO_PORT = 8931
TOKEN = "test-token-123"
APP_DIR = "/home/z/my-project/repo/docs"
SHOTS = "/home/z/my-project/download/e2e-token"

os.makedirs(SHOTS, exist_ok=True)

# Peticiones vistas por el eco (para las aserciones)
seen = {"health": [], "start": [], "session": [], "other": []}


class EcoHandler(BaseHTTPRequestHandler):
    """Imita al TokenAuthenticator del gateway de PocketHost 0.1.0:
    solo acepta cabeceras X-PocketHost-Token / Bearer / Basic."""

    def _auth(self):
        h = self.headers.get("X-PocketHost-Token")
        if h == TOKEN:
            return "header"
        auth = self.headers.get("Authorization") or ""
        if auth == f"Bearer {TOKEN}":
            return "bearer"
        if auth.startswith("Basic "):
            return "basic-maybe"
        return None

    def _reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        # CORS solo para el test (en producción la UI y el gateway están en
        # el mismo host, o el navegador ya permite la petición simple)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-PocketHost-Token, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        # preflight CORS del test (distinto origen :8930 -> :8931)
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-PocketHost-Token, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        a = self._auth()
        path = self.path.split("?")[0]
        if path == "/api/health":
            seen["health"].append(a)
            return self._reply(200 if a else 401, {"ok": True} if a else {"detail": "missing token"})
        if path.startswith("/api/capture/"):
            seen["session"].append((path, a))
            if not a:
                return self._reply(401, {"detail": "missing token"})
            return self._reply(200, {
                "status": "done", "calls": [{"id": "c1", "method": "GET", "url": "https://ejemplo.com/"}],
                "error": None,
            })
        seen["other"].append((path, a))
        self._reply(404, {"detail": "no"})

    def do_POST(self):
        a = self._auth()
        path = self.path.split("?")[0]
        n = int(self.headers.get("Content-Length") or 0)
        payload = json.loads(self.rfile.read(n) or b"{}")
        seen["start"].append((path, a, payload.get("url")))
        if not a:
            return self._reply(401, {"detail": "missing token"})
        return self._reply(200, {"session_id": "s-e2e", "engine": "auto"})


def main():
    # Servidor de la UI (file:// no permite módulos ES)
    os.system(f"cd {APP_DIR} && nohup python3 -m http.server {UI_PORT} >/dev/null 2>&1 &")
    eco = ThreadingHTTPServer(("127.0.0.1", ECO_PORT), EcoHandler)
    threading.Thread(target=eco.serve_forever, daemon=True).start()

    fails = []

    def check(name, cond, extra=""):
        print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f"  ({extra})" if extra and not cond else ""))
        if not cond:
            fails.append(name)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 375, "height": 700})
        page.goto(f"http://127.0.0.1:{UI_PORT}/")
        page.wait_for_load_state("networkidle")

        # --- 1. hint aparece al escribir #token, desaparece sin él ---
        page.click('button[data-tab="capture"]')   # activar la pestaña Capturar
        page.fill("#server-url", "http://127.0.0.1:8931")
        hint_visible = page.is_visible("#ph-token-hint")
        page.fill("#server-url", f"http://127.0.0.1:{ECO_PORT}#{TOKEN}")
        page.wait_for_timeout(300)
        hint_visible_token = page.is_visible("#ph-token-hint")
        check("hint oculto sin #token", not hint_visible)
        check("hint visible con #token", hint_visible_token)
        page.screenshot(path=f"{SHOTS}/01-hint-token.png")

        # --- 2. captura: health + start deben llevar la cabecera ---
        page.fill("#capture-url", "https://ejemplo.com/")
        page.click("#btn-start-capture")
        page.wait_for_timeout(2500)

        check("GET /api/health con token", seen["health"] and all(h == "header" for h in seen["health"]),
              f"health={seen['health']}")
        starts = [s for s in seen["start"] if s[0] == "/api/capture/start"]
        check("POST /api/capture/start con token", starts and all(s[1] == "header" for s in starts),
              f"start={starts}")
        page.screenshot(path=f"{SHOTS}/02-captura-iniciada.png")

        # --- 3. poll manual ---
        page.click("#btn-poll-capture")
        page.wait_for_timeout(1200)
        sess = [s for s in seen["session"] if s[0] == "/api/capture/s-e2e"]
        check("GET /api/capture/<id> con token", sess and all(s[1] == "header" for s in sess),
              f"session={sess}")
        page.screenshot(path=f"{SHOTS}/03-poll.png")

        # --- 4. persistencia tras recargar ---
        page.reload()
        page.wait_for_load_state("networkidle")
        page.click('button[data-tab="capture"]')   # la UI vuelve a la pestaña cURL
        val = page.input_value("#server-url")
        check("URL#token persiste tras recargar", val == f"http://127.0.0.1:{ECO_PORT}#{TOKEN}", val)
        check("hint visible tras recargar", page.is_visible("#ph-token-hint"))

        browser.close()

    eco.shutdown()
    print()
    if fails:
        print(f"RESULT: FAIL ({len(fails)}): {fails}")
        sys.exit(1)
    print("RESULT: PASS (token PocketHost enviado en health, start y poll; hint y persistencia OK)")


if __name__ == "__main__":
    main()
