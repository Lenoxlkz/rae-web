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
        elif self.path.startswith("/api/mangas"):
            # listado paginado estilo Laravel: responde a cualquier combinación
            # de query (order, per_page, lang) para probar la consolidación
            payload = {
                "data": [{"id": 1, "title": "One Piece", "cover": "u"}],
                "meta": {"current_page": 1, "total": 60},
            }
            self._send(200, json.dumps(payload), "application/json")
        elif self.path == "/api/views":
            # 204 sin cuerpo: el caso difícil de los clientes generados
            if self.headers.get("Content-Type", "").startswith("application/json"):
                self.send_response(204)
                self.end_headers()
            else:
                self._send(400, json.dumps({"error": "Content-Type must be application/json"}), "application/json")
        elif self.path == "/api/cart/add":
            # valida que el POST lleve JSON con Content-Type correcto
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            except ValueError:
                self._send(400, json.dumps({"error": "invalid json"}), "application/json")
                return
            if not isinstance(body.get("product_id"), int) or not isinstance(body.get("qty"), int):
                self._send(400, json.dumps({"error": "product_id and qty must be integers"}), "application/json")
                return
            self._send(200, json.dumps({"ok": True, "added": body}), "application/json")
        elif self.path.startswith("/api/mangas/"):
            slug = self.path.rsplit("/", 1)[-1].split("?")[0]
            payload = {"slug": slug, "title": "One Piece", "chapters": 1120, "status": None}
            self._send(200, json.dumps(payload), "application/json")
        elif self.path.startswith("/api/etag/"):
            # 304 con If-None-Match: el caso difícil del orden de comprobaciones
            # (304 no es "ok" para fetch pero es una respuesta sin cuerpo válida)
            etag = '"v1"'
            if self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.end_headers()
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("ETag", etag)
                body = json.dumps({"version": 1, "label": "datos estables"})
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body.encode())
        else:
            self._send(404, json.dumps({"error": "not found"}), "application/json")
        if self.path == "/api/views":
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length) if length else b""
            try:
                data = json.loads(body) if body else {}
            except ValueError:
                self._send(400, json.dumps({"error": "invalid json"}), "application/json")
                return
            if "slug" not in data:
                self._send(400, json.dumps({"error": "slug required"}), "application/json")
                return
            # 204: registrado sin contenido de respuesta
            self.send_response(204)
            self.end_headers()
        elif self.path == "/api/cart/add":
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length) if length else b""
            try:
                data = json.loads(body) if body else {}
            except ValueError:
                self._send(400, json.dumps({"error": "invalid json"}), "application/json")
                return
            if not isinstance(data.get("product_id"), int) or not isinstance(data.get("qty"), int):
                self._send(400, json.dumps({"error": "product_id and qty must be integers"}), "application/json")
                return
            self._send(200, json.dumps({"ok": True, "added": data}), "application/json")
        else:
            self._send(404, json.dumps({"error": "not found"}), "application/json")

    def do_POST(self):
        if self.path == "/api/views":
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length) if length else b""
            try:
                data = json.loads(body) if body else {}
            except ValueError:
                self._send(400, json.dumps({"error": "invalid json"}), "application/json")
                return
            if "slug" not in data:
                self._send(400, json.dumps({"error": "slug required"}), "application/json")
                return
            # 204: registrado sin contenido de respuesta
            self.send_response(204)
            self.end_headers()
        elif self.path == "/api/cart/add":
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length) if length else b""
            try:
                data = json.loads(body) if body else {}
            except ValueError:
                self._send(400, json.dumps({"error": "invalid json"}), "application/json")
                return
            if not isinstance(data.get("product_id"), int) or not isinstance(data.get("qty"), int):
                self._send(400, json.dumps({"error": "product_id and qty must be integers"}), "application/json")
                return
            self._send(200, json.dumps({"ok": True, "added": data}), "application/json")
        else:
            self._send(404, json.dumps({"error": "not found"}), "application/json")


def main():
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"servidor demo en http://127.0.0.1:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
