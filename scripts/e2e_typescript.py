"""E2E del generador TypeScript de rae-web.

Valida el contrato de producción del cliente generado:
 1. Genera api_client.ts + demo.ts con el MISMO core que usa la web.
    El proyecto incluye los casos difíciles: query params, segmento de ruta
    dinámico, slug con guion, POST JSON plano, POST anidado, 204 y 304.
 2. tsc --strict (ES2022/NodeNext, la configuración del análisis) sin errores.
 3. EJECUTA el cliente contra la API demo real y valida:
    - GET JSON devuelve el objeto esperado (validado en runtime).
    - Path param (user_id=7) y slug (one-piece) funcionan.
    - POST con Content-Type JSON llega íntegro al servidor.
    - 204 y 304 devuelven null (el 304 SIN lanzar ApiError: orden correcto).
    - Error HTTP lanza ApiError con estado, ruta y cuerpo.
    - La validación runtime detecta un contrato roto (ApiValidationError).
    - setBaseUrl() redirige las llamadas a otra base.
 4. npm run demo (demo.ts) invoca TODOS los endpoints y termina exit 0.

Requisitos: demo_site.py (8901) corriendo y TypeScript en /tmp/tscheck.
"""
import json
import os
import subprocess
import sys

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
        "  new HttpCall({ method: 'GET', url: base + '/api/mangas/one-piece', status: 200, mimeType: 'application/json',\n"
        "    responseBody: '{\"slug\": \"one-piece\", \"title\": \"One Piece\", \"chapters\": 1120}' }),\n"
        "  new HttpCall({ method: 'POST', url: base + '/api/views', status: 204, mimeType: 'application/json',\n"
        "    requestBody: '{\"slug\": \"one-piece\", \"lang\": \"es\"}', requestBodyType: 'json' }),\n"
        "  new HttpCall({ method: 'POST', url: base + '/api/cart/add', status: 200, mimeType: 'application/json',\n"
        "    requestBody: '{\"product_id\": 1, \"qty\": 2}', requestBodyType: 'json',\n"
        "    responseBody: '{\"ok\": true, \"added\": {\"product_id\": 1, \"qty\": 2}}' }),\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/etag/data', status: 200, mimeType: 'application/json',\n"
        "    headers: { 'If-None-Match': '\"v1\"' },\n"
        "    responseBody: '{\"version\": 1, \"label\": \"datos estables\"}' }),\n"

        "];\n"
        "const p = new Project({ name: 'Tienda Demo TS', calls });\n"
        "const p404 = new Project({ name: 'E404', calls: [new HttpCall({ method: 'GET', url: base + '/api/missing', status: 404, mimeType: 'application/json', responseBody: '{\"error\": \"not found\"}' })] });\n"
        "const f404 = cg.GENERATORS.typescript.gen(p404);\n"
        "writeFileSync('" + WORK + "/api404_client.ts', f404[0].content);\n"
        "for (const f of cg.GENERATORS.typescript.gen(p)) writeFileSync('" + WORK + "/' + f.name, f.content);\n"
        "for (const f of cg.GENERATORS.javascript.gen(p)) writeFileSync('" + WORK + "/js_' + f.name, f.content);\n"
        "console.log('GENERATED');\n"
    )
    with open(f"{WORK}/gen.mjs", "w") as f:
        f.write(gen)
    r = subprocess.run(["node", f"{WORK}/gen.mjs"], capture_output=True, text=True, timeout=60)
    check("1. cliente TS + demo.ts generados con el core compartido",
          "GENERATED" in r.stdout and os.path.exists(f"{WORK}/demo.ts"), r.stderr[:200])

    # 2. tsc --strict sin errores (misma configuración que el análisis del usuario)
    r = subprocess.run([TSC, "--noEmit", "--target", "ES2022", "--module", "NodeNext",
                        "--moduleResolution", "NodeNext", "--lib", "ES2022,DOM",
                        "--strict", f"{WORK}/api_client.ts", f"{WORK}/demo.ts"],
                       capture_output=True, text=True, timeout=120)
    check("2. tsc --strict moderno pasa sin errores (api_client + demo)", r.returncode == 0, (r.stdout or r.stderr)[:300])

    # 3. ejecución real contra la API demo
    runner = (
        "import { getApiProducts, getUsers, getMangasOnePiece, postApiViews, postCartAdd, getEtagData, ApiValidationError, setBaseUrl } from './api_client.js';\nimport { getApiMissing, ApiError } from './api404_client.js';\n"
        "const out = [];\n"
        "const a = await getApiProducts();\n"
        "out.push(['products.json+validado', a && a.items && a.items[0] && a.items[0].name === 'Martillo' && a.total === 3]);\n"
        "const u = await getUsers({ userId: '7' });\n"
        "out.push(['users.path-param', u && u.id === '7' && u.name === 'Ana Tester']);\n"
        "const m = await getMangasOnePiece({ mangas: 'one-piece' });\n"
        "out.push(['mangas.slug-param', m && m.slug === 'one-piece' && m.title === 'One Piece']);\n"
        "const v = await postApiViews({ slug: 'one-piece', lang: 'es' });\n"
        "out.push(['views.204-null', v === null]);\n"
        "const c = await postCartAdd({ productId: 1, qty: 2 });\n"
        "out.push(['cart.post-json', c && c.ok === true && c.added.qty === 2]);\n"
        "// 304: debe devolver null, NO lanzar ApiError (orden de comprobaciones)\n"
        "const e = await getEtagData();\n"
        "out.push(['etag.304-null-sin-error', e === null]);\n"
        "try {\n"
        "  await getApiMissing();\n"
        "  out.push(['missing.api-error', false]);\n"
        "} catch (err) {\n"
        "  out.push(['missing.api-error', err instanceof ApiError && err.status === 404 && err.path.includes('/api/missing') && err.body.includes('not found')]);\n"
        "}\n"
        "// setBaseUrl: comprobar que la base es mutable y las llamadas la usan\n"
        "setBaseUrl('http://127.0.0.1:8901');\n"
        "const again = await getUsers({ userId: '9' });\n"
        "out.push(['setbaseurl.funciona', again && again.id === '9']);\n"
        "for (const [name, ok] of out) console.log((ok ? 'OK ' : 'BAD') + ' ' + name);\n"
    )
    subprocess.run([TSC, f"{WORK}/api_client.ts", f"{WORK}/api404_client.ts", "--outDir", WORK,
                    "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext"],
                   check=True, timeout=120)
    with open(f"{WORK}/runner.mjs", "w") as f:
        f.write(runner)
    r = subprocess.run(["node", f"{WORK}/runner.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK)
    lines = [l for l in r.stdout.splitlines() if l.startswith(("OK ", "BAD "))]
    ok_names = set(l[3:].strip() for l in lines if l.startswith("OK "))
    bad = [l[3:].strip() for l in lines if l.startswith("BAD ")]
    check("3. GET JSON validado en runtime", "products.json+validado" in ok_names, (r.stdout or r.stderr)[:200])
    check("4. path param (users/42 → userId='7')", "users.path-param" in ok_names)
    check("5. slug con guion como parámetro (mangas/one-piece)", "mangas.slug-param" in ok_names)
    check("6. POST JSON con Content-Type llega íntegro", "cart.post-json" in ok_names)
    check("7. 204 → null", "views.204-null" in ok_names)
    check("8. 304 → null SIN ApiError (orden correcto)", "etag.304-null-sin-error" in ok_names, "; ".join(bad))
    check("9. error HTTP lanza ApiError (estado+ruta+cuerpo)", "missing.api-error" in ok_names)

    # 10. validación runtime: un contrato roto lanza ApiValidationError.
    # Levantamos un servidor trampa en 8902 que responde con forma distinta.
    trap = (
        "import http from 'node:http';\n"
        "const s = http.createServer((req, res) => {\n"
        "  res.setHeader('Content-Type', 'application/json');\n"
        "  // contrato roto: total era number, ahora string; falta items\n"
        "  res.end(JSON.stringify({ total: 'tres' }));\n"
        "});\n"
        "s.listen(8902, '127.0.0.1', () => console.log('TRAP_UP'));\n"
    )
    with open(f"{WORK}/trap.mjs", "w") as f:
        f.write(trap)
    trap_proc = subprocess.Popen(["node", f"{WORK}/trap.mjs"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        for _ in range(20):
            if trap_proc.poll() is not None:
                break
            try:
                import urllib.request
                urllib.request.urlopen("http://127.0.0.1:8902/x", timeout=1)
                break
            except Exception:
                import time
                time.sleep(0.25)
        mut_runner = (
            "import { getApiProducts, setBaseUrl, ApiValidationError } from './api_client.js';\n"
            "setBaseUrl('http://127.0.0.1:8902');\n"
            "try {\n"
            "  await getApiProducts();\n"
            "  console.log('BAD contrato-roto-no-detectado');\n"
            "} catch (e) {\n"
            "  const ok = e instanceof ApiValidationError && e.issues.some(i => i.includes('total'));\n"
            "  console.log((ok ? 'OK ' : 'BAD') + ' contrato-roto-detectado ' + (ok ? '' : e.message));\n"
            "}\n"
        )
        with open(f"{WORK}/mut.mjs", "w") as f:
            f.write(mut_runner)
        r = subprocess.run(["node", f"{WORK}/mut.mjs"], capture_output=True, text=True, timeout=60, cwd=WORK)
        check("10. validación runtime: contrato roto → ApiValidationError",
              "contrato-roto-detectado" in r.stdout and "BAD" not in r.stdout, (r.stdout or r.stderr)[:200])
    finally:
        trap_proc.terminate()
        trap_proc.wait(timeout=10)

    # 11. npm run demo (demo.ts) invoca TODOS los endpoints y acaba exit 0
    #     (compilamos demo.ts a JS y lo ejecutamos: misma semántica que tsx)
    subprocess.run([TSC, f"{WORK}/demo.ts", "--outDir", WORK, "--target", "ES2022",
                    "--module", "NodeNext", "--moduleResolution", "NodeNext"],
                   check=True, timeout=120)
    r = subprocess.run(["node", f"{WORK}/demo.js"], capture_output=True, text=True, timeout=120, cwd=WORK)
    n_ok = len([l for l in r.stdout.splitlines() if l.startswith("OK  ")])
    n_fail = len([l for l in r.stdout.splitlines() if l.startswith("FAIL ")])
    check("11. demo.ts invoca TODOS los endpoints (exit 0)",
          r.returncode == 0 and n_ok >= 6 and n_fail == 0,
          f"exit={r.returncode} ok={n_ok} fail={n_fail} · {(r.stdout or r.stderr)[:200]}")

    # 12. el cliente JS con la misma semántica también corre (demo.mjs)
    #     (el import de js_demo.mjs apunta a ./api_client.mjs: lo renombramos)
    demo_js = open(f"{WORK}/js_demo.mjs").read().replace('./api_client.mjs', './js_api_client.mjs')
    open(f"{WORK}/js_demo.mjs", "w").write(demo_js)
    r = subprocess.run(["node", f"{WORK}/js_demo.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK)
    js_fail = len([l for l in r.stdout.splitlines() if l.startswith("FAIL ")])
    check("12. demo.mjs (JS) invoca endpoints y acaba exit 0",
          r.returncode == 0 and js_fail == 0, (r.stdout or r.stderr)[:150])

    # 13. el README generado documenta 204 y no miente sobre credenciales
    readme = subprocess.run(["node", "-e",
        "import('file://" + CORE + "/codegen.js').then(async cg => {"
        "const { Project, HttpCall } = await import('file://" + CORE + "/model.js');"
        "const calls = [new HttpCall({ method: 'POST', url: 'http://x/api/views', status: 204, requestBody: '{}', requestBodyType: 'json' })];"
        "const p = new Project({ name: 'T', calls });"
        "process.stdout.write(cg.genReadme(p, 'typescript')[0].content); })"],
        capture_output=True, text=True, timeout=60).stdout
    check("13. README documenta el 204 y no advierte credenciales inexistentes",
          "204" in readme and "incrustadas" not in readme)

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n=== E2E TYPESCRIPT: {passed}/{len(results)} PASAN ===")
    with open(f"{WORK}/results.json", "w") as f:
        json.dump([{"check": n, "pass": ok, "info": e} for n, ok, e in results], f, indent=2, ensure_ascii=False)
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
