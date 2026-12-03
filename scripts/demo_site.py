"""Sitio de prueba local: una mini API + página que la consume vía fetch().

Sirve para E2E determinista del pipeline de captura (Obscura/Playwright).
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = 8901


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # silenciar logs
        pass

    def _send(self, code, body, ctype):
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/" or self.path.startswith("/index"):
            html = """<!doctype html>
<html><head><meta charset='utf-8'><title>Tienda Demo</title></head>
<body>
<h1>Tienda Demo</h1>
<ul id='lista'>cargando...</ul>
<div id='usuario'></div>
<script>
// La página llama a su propia API oculta, como cualquier web real
fetch('/api/products?limit=5&category=tools')
  .then(r => r.json())
  .then(d => {
    document.getElementById('lista').innerHTML =
      d.items.map(p => '<li>' + p.name + ' ($' + p.price + ')</li>').join('');
  });
fetch('/api/users/42')
  .then(r => r.json())
  .then(d => {
    document.getElementById('usuario').textContent = 'Usuario: ' + d.name;
  });
</script>
</body></html>"""
            self._send(200, html, "text/html; charset=utf-8")
        elif self.path.startswith("/api/products"):
            payload = {
                "items": [
                    {"id": 1, "name": "Martillo", "price": 9.99},
                    {"id": 2, "name": "Llave inglesa", "price": 14.5},
                    {"id": 3, "name": "Destornillador", "price": 4.25},
                ],
                "total": 3,
                "category": "tools",
            }
            self._send(200, json.dumps(payload), "application/json")
        elif self.path.startswith("/api/users/"):
            uid = self.path.rsplit("/", 1)[-1].split("?")[0]
            payload = {"id": uid, "name": "Ana Tester", "role": "admin", "active": True}
            self._send(200, json.dumps(payload), "application/json")
        else:
            self._send(404, json.dumps({"error": "not found"}), "application/json")


def main():
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"servidor demo en http://127.0.0.1:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
