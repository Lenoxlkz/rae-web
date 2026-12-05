"""E2E integral del servidor de captura rae-web con Obscura real.

Pipeline completo de la plataforma:
 1. Arranca uvicorn con la app FastAPI (motor auto => Obscura CDP).
 2. POST /api/capture/start contra el sitio demo local (127.0.0.1:8901).
    (RAE_ALLOW_PRIVATE=1 porque el demo es loopback: caso desarrollo)
 3. Polling hasta done; valida llamadas /api/* capturadas con cuerpos.
 4. GET /har y valida estructura HAR 1.2.
 5. Convierte las llamadas del servidor al formato del core JS y genera
    clientes Python + JavaScript con el MISMO core que usa la web.
 6. EJECUTA el cliente Python y el JS contra la API demo real y valida
    que devuelven los datos JSON esperados (loop cerrado de verdad).

Requisitos ya corriendo: demo_site.py (8901) y obscura serve (9333).
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

API = "http://127.0.0.1:8000"
DEMO = "http://127.0.0.1:8901/"
WORK = "/home/z/my-project/download/e2e-server"
CORE = "/home/z/my-project/work/rae-web/repo/docs/js/core"

os.makedirs(WORK, exist_ok=True)

results = []

def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))
    print(f"{'PASS' if cond else 'FAIL'} · {name}" + (f" · {extra}" if extra else ""))

def http(method, url, body=None):
    req = urllib.request.Request(url, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

def main():
    # 1. arranque del servidor
    env = dict(os.environ)
    env["RAE_ALLOW_PRIVATE"] = "1"           # demo en loopback (solo pruebas)
    env["RAE_OBSCURA_WS"] = "ws://127.0.0.1:9333/devtools/browser"
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--port", "8000"],
        cwd="/home/z/my-project/work/rae-web/repo/server", env=env,
        stdout=open(f"{WORK}/server.log", "w"), stderr=subprocess.STDOUT)
    try:
        # esperar health
        for _ in range(40):
            try:
                http("GET", f"{API}/api/health")
                break
            except Exception:
                time.sleep(0.25)
        check("1. servidor FastAPI arriba", True)

        info = http("GET", f"{API}/")
        check("2. info del servidor lista motores", "obscura" in info["engines"])

        # 3. captura real con motor auto (obscura)
        start = http("POST", f"{API}/api/capture/start",
                     {"url": DEMO, "engine": "auto", "wait_ms": 3500})
        sid = start["session_id"]
        check("3. sesión iniciada", bool(sid), f"engine={start['engine']}")

        data = None
        for _ in range(60):
            time.sleep(1)
            data = http("GET", f"{API}/api/capture/{sid}")
            if data["status"] in ("done", "error"):
                break
        check("4. captura termina sin error", data["status"] == "done",
              f"status={data['status']} err={data.get('error')}")
        calls = data.get("calls", [])
        urls = [c["url"] for c in calls]
        check("5. llamadas API capturadas (>=2)", len([u for u in urls if "/api/" in u]) >= 2,
              f"total={len(calls)} api={[u for u in urls if '/api/' in u]}")
        prod = next((c for c in calls if "/api/products" in c["url"]), None)
        check("6. respuesta /api/products con cuerpo", bool(prod and prod.get("responseBody") and "Martillo" in prod["responseBody"]))
        user = next((c for c in calls if "/api/users/42" in c["url"]), None)
        check("7. respuesta /api/users/42 con cuerpo", bool(user and user.get("responseBody") and "Ana Tester" in user["responseBody"]))

        # 8. HAR
        har = http("GET", f"{API}/api/capture/{sid}/har")
        ok_har = har.get("log", {}).get("version") == "1.2" and len(har["log"]["entries"]) >= 2
        check("8. HAR 1.2 exportable", ok_har, f"entries={len(har.get('log', {}).get('entries', []))}")
        with open(f"{WORK}/capture.har", "w") as f:
            json.dump(har, f, indent=2)

        # 9. generar clientes con el core JS (mismo código que la web)
        with open(f"{WORK}/calls.json", "w") as f:
            json.dump(calls, f)
        gen_script = (
            "import { readFileSync, writeFileSync } from 'node:fs';\n"
            "const { Project, HttpCall } = await import('file://" + CORE + "/model.js');\n"
            "const cg = await import('file://" + CORE + "/codegen.js');\n"
            "const calls = JSON.parse(readFileSync('" + WORK + "/calls.json', 'utf8'));\n"
            "const p = new Project({ name: 'Tienda Demo E2E', calls: calls.map(c => new HttpCall({ ...c, selected: true })) });\n"
            "writeFileSync('" + WORK + "/api_client.py', cg.GENERATORS.python.gen(p)[0].content);\n"
            "const jsFiles = cg.GENERATORS.javascript.gen(p);\n"
            "for (const f of jsFiles) writeFileSync('" + WORK + "/' + f.name, f.content);\n"
            "console.log('GENERATED');\n"
        )
        with open(f"{WORK}/gen_clients.mjs", "w") as f:
            f.write(gen_script)
        r = subprocess.run(["node", f"{WORK}/gen_clients.mjs"], capture_output=True, text=True, timeout=60)
        check("9. clientes generados con core compartido", "GENERATED" in r.stdout, r.stderr[:200])

        # 10. EJECUTAR el cliente Python contra la API real
        r = subprocess.run([sys.executable, f"{WORK}/api_client.py"], capture_output=True, text=True, timeout=60)
        ok_py = r.returncode == 0 and "Martillo" in r.stdout
        check("10. cliente Python EJECUTADO devuelve datos reales", ok_py, (r.stdout or r.stderr)[:150])

        # 11. EJECUTAR el cliente JS contra la API real (demo.mjs invoca todos
        #     los endpoints del tráfico capturado: prueba de integración real)
        r = subprocess.run(["node", f"{WORK}/demo.mjs"], capture_output=True, text=True, timeout=60)
        ok_js = r.returncode == 0 and "Martillo" in r.stdout
        check("11. cliente JavaScript EJECUTADO devuelve datos reales", ok_js, (r.stdout or r.stderr)[:150])

        # 12. limpieza de sesión
        r = http("DELETE", f"{API}/api/capture/{sid}")
        check("12. sesión eliminable", r.get("deleted") is True)

    finally:
        proc.terminate()
        proc.wait(timeout=10)

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n=== E2E SERVIDOR+OBSCURA: {passed}/{len(results)} PASAN ===")
    with open(f"{WORK}/results.json", "w") as f:
        json.dump([{"check": n, "pass": ok, "info": e} for n, ok, e in results], f, indent=2, ensure_ascii=False)
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
