#!/usr/bin/env python3
"""API local determinista para ejecutar clientes generados en CI.

Solo escucha en 127.0.0.1 y devuelve datos de fixture sin secretos.
"""
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse


class Handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/series/popular":
            self._json(200, {
                "data": [{
                    "id": 1, "title": "Fixture", "score": 4.5, "active": True,
                    "status": "ongoing", "author": {"name": "Ana", "email": "fixture@example.test"},
                }],
                "page": 1, "total_pages": 1, "next": None,
            })
        elif path == "/api/search/suggest":
            self._json(200, {"suggestions": [{"id": 1, "title": "Fixture"}]})
        elif path == "/health":
            self._json(200, {"ok": True})
        else:
            self._json(404, {"error": "not found", "code": "NOT_FOUND"})

    def do_POST(self):
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        if path == "/api/login":
            self._json(401, {"error": "bad credentials", "code": "AUTH"})
        else:
            self._json(404, {"error": "not found", "code": "NOT_FOUND"})

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 8765), Handler).serve_forever()
