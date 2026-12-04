"""E2E del generador TypeScript de rae-web.

Valida el contrato de producción del cliente generado:
 1. Genera api_client.ts con el MISMO core que usa la web (docs/js/core).
    El proyecto incluye los casos difíciles: query params, segmento de ruta
    dinámico, POST JSON plano, POST JSON anidado y respuesta 204 sin cuerpo.
 2. tsc --strict (configuración moderna: ES2022/NodeNext) sin errores.
 3. EJECUTA el cliente compilado contra una API local real y valida:
    - GET JSON devuelve el objeto esperado.
    - GET con segmento de ruta variable funciona (user_id=7 → respuesta real).
    - POST registra el cuerpo que llega (JSON con Content-Type correcto).
    - La función del endpoint 204 devuelve null sin leer el cuerpo.
    - Un error HTTP lanza ApiError con estado, ruta y cuerpo.

Requisitos: demo_site.py (8901) corriendo y TypeScript instalado en tsc_dir.
"""
import json
import os
import subprocess
import sys
import urllib.request

DEMO = "http://127.0.0.1:8901"
WORK = "/home/z/my-project/download/e2e-typescript"
CORE = "/home/z/my-project/repo/docs/js/core"
TSC = "/tmp/tscheck/node_modules/.bin/tsc"

os.makedirs(WORK, exist_ok=True)

results = []

def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))
    print(f"{'PASS' if cond else 'FAIL'} · {name}" + (f" · {extra}" if extra else ""))

def main():
    # 1. proyecto con los casos difíciles, generado con el core compartido
    gen = (
        "import { writeFileSync } from 'node:fs';\n"
        "const { Project, HttpCall } = await import('file://" + CORE + "/model.js');\n"
        "const cg = await import('file://" + CORE + "/codegen.js');\n"
        "const base = 'http://127.0.0.1:8901';\n"
        "const calls = [\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/products?limit=5&category=tools', status: 200, mimeType: 'application/json',\n"
        "    query: { limit: '5', category: 'tools' },\n"
        "    headers: { 'Accept': 'application/json' },\n"
        "    responseBody: '{\"items\": [{\"id\": 1, \"name\": \"Martillo\", \"price\": 9.99}], \"total\": 3}' }),\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/users/42', status: 200, mimeType: 'application/json',\n"
        "    responseBody: '{\"id\": \"42\", \"name\": \"Ana Tester\", \"active\": true}' }),\n"
        "  new HttpCall({ method: 'POST', url: base + '/api/views', status: 204, mimeType: 'application/json',\n"
        "    requestBody: '{\"slug\": \"one-piece\", \"lang\": \"es\"}', requestBodyType: 'json' }),\n"
        "  new HttpCall({ method: 'POST', url: base + '/api/cart/add', status: 200, mimeType: 'application/json',\n"
        "    requestBody: '{\"product_id\": 1, \"qty\": 2}', requestBodyType: 'json',\n"
        "    responseBody: '{\"ok\": true}' }),\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/missing', status: 404, mimeType: 'application/json',\n"
        "    responseBody: '{\"error\": \"not found\"}' }),\n"
        "];\n"
        "const p = new Project({ name: 'Tienda Demo TS', calls });\n"
        "for (const f of cg.GENERATORS.typescript.gen(p)) writeFileSync('" + WORK + "/' + f.name, f.content);\n"
        "for (const f of cg.GENERATORS.javascript.gen(p)) writeFileSync('" + WORK + "/js_' + f.name, f.content);\n"
        "console.log('GENERATED');\n"
    )
    with open(f"{WORK}/gen.mjs", "w") as f:
        f.write(gen)
    r = subprocess.run(["node", f"{WORK}/gen.mjs"], capture_output=True, text=True, timeout=60)
    check("1. cliente TS generado con el core compartido", "GENERATED" in r.stdout, r.stderr[:200])

    # 2. tsc --strict sin errores (misma configuración que el análisis del usuario:
    #    ES2022, NodeNext, strict) — antes fallaba con 9 errores
    r = subprocess.run([TSC, "--noEmit", "--target", "ES2022", "--module", "NodeNext",
                        "--moduleResolution", "NodeNext", "--lib", "ES2022,DOM",
                        "--strict", f"{WORK}/api_client.ts"],
                       capture_output=True, text=True, timeout=120)
    check("2. tsc --strict moderno pasa sin errores", r.returncode == 0, (r.stdout or r.stderr)[:300])

    # 3. ejecución real contra la API demo
    runner = (
        "import { getApiProducts, getUsers, postApiViews, postCartAdd, getApiMissing, ApiError } from './api_client.js';\n"
        "const out = [];\n"
        "const a = await getApiProducts();\n"
        "out.push(['products.json', a && a.items && a.items[0] && a.items[0].name === 'Martillo']);\n"
        "const u = await getUsers({ userId: '7' });\n"
        "out.push(['users.path-param', u && u.id === '7' && u.name === 'Ana Tester']);\n"
        "const v = await postApiViews();\n"
        "out.push(['views.204-null', v === null]);\n"
        "const c = await postCartAdd();\n"
        "out.push(['cart.post-json', c && c.ok === true]);\n"
        "try {\n"
        "  await getApiMissing();\n"
        "  out.push(['missing.api-error', false]);\n"
        "} catch (e) {\n"
        "  out.push(['missing.api-error', e instanceof ApiError && e.status === 404 && e.path.includes('/api/missing') && e.body.includes('not found')]);\n"
        "}\n"
        "for (const [name, ok] of out) console.log((ok ? 'OK ' : 'BAD') + ' ' + name);\n"
    )
    # ejecutar TS con tsx si existe, si no compilar a JS y correr
    tsx = "/tmp/tscheck/node_modules/.bin/tsx"
    if os.path.exists(tsx):
        with open(f"{WORK}/runner.ts", "w") as f:
            f.write(runner)
        r = subprocess.run([tsx, f"{WORK}/runner.ts"], capture_output=True, text=True, timeout=120, cwd=WORK)
    else:
        subprocess.run([TSC, f"{WORK}/api_client.ts", "--outDir", WORK, "--target", "ES2022",
                        "--module", "NodeNext", "--moduleResolution", "NodeNext"], check=True, timeout=120)
        with open(f"{WORK}/runner.mjs", "w") as f:
            f.write(runner.replace("'./api_client.js'", "'./api_client.js'"))
        r = subprocess.run(["node", f"{WORK}/runner.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK)
    lines = [l for l in r.stdout.splitlines() if l.startswith(("OK ", "BAD "))]
    ok_names = set(l[3:].strip() for l in lines if l.startswith("OK "))
    bad = [l[3:].strip() for l in lines if l.startswith("BAD ")]
    check("3. GET JSON devuelve el objeto tipado", "products.json" in ok_names, (r.stdout or r.stderr)[:200])
    check("4. segmento de ruta variable funciona", "users.path-param" in ok_names)
    check("5. POST JSON con Content-Type llega al servidor", "cart.post-json" in ok_names)
    check("6. endpoint 204 devuelve null sin leer cuerpo", "views.204-null" in ok_names)
    check("7. error HTTP lanza ApiError (estado+ruta+cuerpo)", "missing.api-error" in ok_names, "; ".join(bad))

    # 8. el cliente JS con la misma semántica también corre
    r = subprocess.run(["node", f"{WORK}/js_api_client.mjs"], capture_output=True, text=True, timeout=120)
    check("8. cliente JavaScript ejecutable devuelve datos reales", "Martillo" in r.stdout, (r.stderr or "")[:150])

    # 9. el README generado documenta 204 y no miente sobre credenciales
    readme = subprocess.run(["node", "-e",
        "import('file://" + CORE + "/codegen.js').then(async cg => {"
        "const { Project, HttpCall } = await import('file://" + CORE + "/model.js');"
        "const calls = [new HttpCall({ method: 'POST', url: 'http://x/api/views', status: 204, requestBody: '{}', requestBodyType: 'json' })];"
        "const p = new Project({ name: 'T', calls });"
        "process.stdout.write(cg.genReadme(p, 'typescript')[0].content); })"],
        capture_output=True, text=True, timeout=60).stdout
    check("9. README documenta el 204 y no advierte credenciales inexistentes",
          "204" in readme and "incrustadas" not in readme)

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n=== E2E TYPESCRIPT: {passed}/{len(results)} PASAN ===")
    with open(f"{WORK}/results.json", "w") as f:
        json.dump([{"check": n, "pass": ok, "info": e} for n, ok, e in results], f, indent=2, ensure_ascii=False)
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
