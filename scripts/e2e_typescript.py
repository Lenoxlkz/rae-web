"""E2E del generador TypeScript de rae-web (arquitectura endurecida).

Valida el contrato de producción del cliente generado:
 1. Genera api_client.ts + demo.ts con el MISMO core que usa la web.
    Incluye casos difíciles: query params, path param, slug, POST JSON,
    204/304, y DOS variantes de /api/mangas (consolidación en 1 función).
 2. tsc --strict (ES2022/NodeNext) sin errores.
 3. EJECUTA el cliente contra la API demo real:
    - GET JSON validado; path param; consolidación funcional; 204/304 → null.
    - Error HTTP → ApiError (estado, ruta, cuerpo).
    - createApiClient() con baseUrl propio.
    - Timeout REAL (puerto colgado) → ApiTimeoutError en ~400 ms.
 4. Servidores trampa (8902/8905): retries GET 502→200; POST 503 SIN
    reintento (contador); no-JSON con content-type json → ApiParseError;
    200 con cuerpo vacío → null; contrato roto → ApiValidationError;
    hang → ApiTimeoutError.
 5. demo.ts: read-only por defecto (omite POST), --write lo incluye.

Requisitos: demo_site.py (8901) corriendo; TypeScript en /tmp/tstypes.
"""
import json
import os
import subprocess
import sys

DEMO = "http://127.0.0.1:8901"
WORK = "/home/z/my-project/download/e2e-typescript"
CORE = "/home/z/my-project/repo/docs/js/core"
TSC = "/tmp/tstypes/node_modules/.bin/tsc"
TSC_FLAGS = ["--noEmit", "--target", "ES2022", "--module", "NodeNext",
             "--moduleResolution", "NodeNext", "--lib", "ES2022,DOM",
             "--typeRoots", "/tmp/tstypes/node_modules/@types", "--types", "node", "--strict"]

os.makedirs(WORK, exist_ok=True)

results = []

def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))
    print(f"{'PASS' if cond else 'FAIL'} · {name}" + (f" · {extra}" if extra else ""))

def wait_port(url):
    import time
    import urllib.request
    for _ in range(20):
        try:
            urllib.request.urlopen(url, timeout=1)
            return True
        except Exception:
            time.sleep(0.25)
    return False

def main():
    # 1. proyecto con los casos difíciles + 2 variantes de /api/mangas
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
        "  new HttpCall({ method: 'GET', url: base + '/api/mangas?order=new&per_page=12', status: 200, mimeType: 'application/json',\n"
        "    query: { order: 'new', per_page: '12' },\n"
        "    responseBody: '{\"data\": [{\"id\": 1, \"title\": \"One Piece\"}], \"meta\": {\"total\": 60}}' }),\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/mangas?order=views&per_page=30', status: 200, mimeType: 'application/json',\n"
        "    query: { order: 'views', per_page: '30' },\n"
        "    responseBody: '{\"data\": [{\"id\": 2, \"title\": \"Naruto\", \"cover\": \"u\"}], \"meta\": {\"total\": 60}, \"links\": {\"first\": \"f\"}}' }),\n"
        "  new HttpCall({ method: 'POST', url: base + '/api/views', status: 204, mimeType: 'application/json',\n"
        "    requestBody: '{\"slug\": \"one-piece\", \"lang\": \"es\"}', requestBodyType: 'json' }),\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/etag/data', status: 200, mimeType: 'application/json',\n"
        "    headers: { 'If-None-Match': '\"v1\"' },\n"
        "    responseBody: '{\"version\": 1, \"label\": \"datos estables\"}' }),\n"
        "];\n"
        "const p = new Project({ name: 'Tienda Demo TS', calls });\n"
        "for (const f of cg.GENERATORS.typescript.gen(p)) writeFileSync('" + WORK + "/' + f.name, f.content);\n"
        "for (const f of cg.GENERATORS.javascript.gen(p)) writeFileSync('" + WORK + "/js_' + f.name, f.content);\n"
        "const p404 = new Project({ name: 'E404', calls: [new HttpCall({ method: 'GET', url: base + '/api/missing', status: 404, mimeType: 'application/json', responseBody: '{\"error\": \"not found\"}' })] });\n"
        "const f404 = cg.GENERATORS.typescript.gen(p404);\n"
        "writeFileSync('" + WORK + "/api404_client.ts', f404[0].content);\n"
        "console.log('GENERATED');\n"
    )
    with open(f"{WORK}/gen.mjs", "w") as f:
        f.write(gen)
    r = subprocess.run(["node", f"{WORK}/gen.mjs"], capture_output=True, text=True, timeout=60)
    check("1. cliente TS + demo.ts generados (2 variantes de /api/mangas)",
          "GENERATED" in r.stdout and os.path.exists(f"{WORK}/demo.ts"), r.stderr[:200])

    # 1b. consolidación: 2 variantes → UNA función
    code = open(f"{WORK}/api_client.ts").read()
    n_fns = code.count("export async function")
    check("1b. consolidación: 2 variantes → 1 función getApiMangas con unión de params",
          n_fns == 5 and 'order = "new"' in code and 'perPage = "12"' in code and
          "consolidando 2 llamadas" in code, f"fx={n_fns}")

    # 2. tsc --strict
    r = subprocess.run([TSC] + TSC_FLAGS + [f"{WORK}/api_client.ts", f"{WORK}/demo.ts"],
                       capture_output=True, text=True, timeout=120)
    check("2. tsc --strict moderno pasa sin errores (api_client + demo)", r.returncode == 0, (r.stdout or r.stderr)[:300])

    # 3. ejecución real contra la API demo
    subprocess.run([TSC, f"{WORK}/api_client.ts", f"{WORK}/api404_client.ts", "--outDir", WORK,
                    "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext",
                    "--typeRoots", "/tmp/tstypes/node_modules/@types", "--types", "node"],
                   check=True, timeout=120)
    runner = (
        "import { getApiProducts, getApiUsersByUserId, getApiMangas, postApiViews, getApiEtagData, createApiClient, ApiTimeoutError } from './api_client.js';\n"
        "import { getApiMissing, ApiError } from './api404_client.js';\n"
        "const out = [];\n"
        "const a = await getApiProducts();\n"
        "out.push(['products.json+validado', a && a.items && a.items[0].name === 'Martillo' && a.total === 3]);\n"
        "const u = await getApiUsersByUserId({ userId: '7' });\n"
        "out.push(['users.path-param', u && u.id === '7']);\n"
        "const m1 = await getApiMangas({ order: 'new', perPage: '12' });\n"
        "const m2 = await getApiMangas({ order: 'views', perPage: '30' });\n"
        "out.push(['mangas.consolidada-ambas-variantes', m1 && m2 && Array.isArray(m1.data) && m1.data[0].title === 'One Piece' && m2.data[0].title === 'One Piece']);\n"
        "const v = await postApiViews({ slug: 'one-piece', lang: 'es' });\n"
        "out.push(['views.204-null', v === null]);\n"
        "const e = await getApiEtagData();\n"
        "out.push(['etag.304-null-sin-error', e === null]);\n"
        "try {\n"
        "  await getApiMissing();\n"
        "  out.push(['missing.api-error', false]);\n"
        "} catch (err) {\n"
        "  out.push(['missing.api-error', err instanceof ApiError && err.status === 404 && err.path.includes('/api/missing') && err.body.includes('not found')]);\n"
        "}\n"
        "const client = createApiClient({ baseUrl: 'http://127.0.0.1:8901' });\n"
        "const viaFactory = await client.request('GET', '/api/users/9', null, {});\n"
        "out.push(['factory.instancia-propia', viaFactory && viaFactory.id === '9']);\n"
        "const slow = createApiClient({ baseUrl: 'http://10.255.255.1:9999', timeoutMs: 400 });\n"
        "const t0 = Date.now();\n"
        "try { await slow.request('GET', '/x', null, {}); out.push(['timeout.real', false]); }\n"
        "catch (err) { out.push(['timeout.real', err instanceof ApiTimeoutError && Date.now() - t0 < 2000]); }\n"
        "for (const [name, ok] of out) console.log((ok ? 'OK ' : 'BAD') + ' ' + name);\n"
    )
    with open(f"{WORK}/runner.mjs", "w") as f:
        f.write(runner)
    r = subprocess.run(["node", f"{WORK}/runner.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK)
    ok_names = set(l[3:].strip() for l in r.stdout.splitlines() if l.startswith("OK "))
    bad = [l[4:].strip() for l in r.stdout.splitlines() if l.startswith("BAD")]
    check("3. GET JSON validado en runtime", "products.json+validado" in ok_names, (r.stdout or r.stderr)[:200])
    check("4. path param (users/42 → userId='7')", "users.path-param" in ok_names)
    check("5. consolidación funcional: getApiMangas sirve ambas variantes", "mangas.consolidada-ambas-variantes" in ok_names, "; ".join(bad))
    check("6. 204 → null", "views.204-null" in ok_names)
    check("7. 304 → null SIN ApiError", "etag.304-null-sin-error" in ok_names)
    check("8. error HTTP → ApiError (estado+ruta+cuerpo)", "missing.api-error" in ok_names)
    check("9. createApiClient con baseUrl propio funciona", "factory.instancia-propia" in ok_names)
    check("10. timeout REAL → ApiTimeoutError (~400 ms)", "timeout.real" in ok_names)

    # 10b-f. servidores trampa
    with open(f"{WORK}/trap.mjs", "w") as f:
        f.write(
            "import http from 'node:http';\n"
            "let hits = 0;\n"
            "const s = http.createServer((req, res) => {\n"
            "  if (req.url.startsWith('/retry')) { hits++; if (hits === 1) { res.writeHead(502); res.end('bad'); } else { res.writeHead(200, {'content-type': 'application/json'}); res.end('{\"ok\": true}'); } }\n"
            "  else if (req.url.startsWith('/brokenjson')) { res.writeHead(200, {'content-type': 'application/json'}); res.end('<html>no json</html>'); }\n"
            "  else if (req.url.startsWith('/empty')) { res.writeHead(200, {'content-type': 'application/json'}); res.end(); }\n"
            "  else if (req.url.startsWith('/hang')) { /* nunca responde */ }\n"
            "  else if (req.url.startsWith('/contract')) { res.writeHead(200, {'content-type': 'application/json'}); res.end(JSON.stringify({ total: 'tres' })); }\n"
            "  else { res.writeHead(404); res.end(); }\n"
            "});\n"
            "s.listen(8902, '127.0.0.1', () => console.log('TRAP_UP'));\n"
        )
    trap_proc = subprocess.Popen(["node", f"{WORK}/trap.mjs"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        wait_port("http://127.0.0.1:8902/retry")
        with open(f"{WORK}/mut.mjs", "w") as f:
            f.write(
                "import { createApiClient, ApiParseError, ApiValidationError, ApiTimeoutError } from './api_client.js';\n"
                "const out = [];\n"
                "const c = createApiClient({ baseUrl: 'http://127.0.0.1:8902', retries: 2 });\n"
                "const r = await c.request('GET', '/retry', null, {});\n"
                "out.push(['retries.get-502-then-200', r && r.ok === true]);\n"
                "try {\n"
                "  await c.request('GET', '/brokenjson', { total: 'number' }, {});\n"
                "  out.push(['nojson.parse-error', false]);\n"
                "} catch (e) { out.push(['nojson.parse-error', e instanceof ApiParseError]); }\n"
                "const empty = await c.request('GET', '/empty', null, {});\n"
                "out.push(['empty200.null', empty === null]);\n"
                "try {\n"
                "  await c.request('GET', '/contract', { total: 'number' }, {});\n"
                "  out.push(['contrato-roto', false]);\n"
                "} catch (e) { out.push(['contrato-roto', e instanceof ApiValidationError && e.issues.some(i => i.includes('total'))]); }\n"
                "const fast = createApiClient({ baseUrl: 'http://127.0.0.1:8902', timeoutMs: 350, retries: 0 });\n"
                "const t0 = Date.now();\n"
                "try { await fast.request('GET', '/hang', null, {}); out.push(['hang.timeout', false]); }\n"
                "catch (e) { out.push(['hang.timeout', e instanceof ApiTimeoutError && Date.now() - t0 < 2000]); }\n"
                "for (const [name, ok] of out) console.log((ok ? 'OK ' : 'BAD') + ' ' + name);\n"
            )
        r = subprocess.run(["node", f"{WORK}/mut.mjs"], capture_output=True, text=True, timeout=60, cwd=WORK)
        ok2 = set(l[3:].strip() for l in r.stdout.splitlines() if l.startswith("OK "))
        bad2 = [l[4:].strip() for l in r.stdout.splitlines() if l.startswith("BAD")]
        check("10b. retries: GET 502→200 en 2.º intento", "retries.get-502-then-200" in ok2, "; ".join(bad2))
        check("10c. no-JSON con content-type JSON → ApiParseError", "nojson.parse-error" in ok2)
        check("10d. 200 con cuerpo vacío → null (sin fiarse de content-length)", "empty200.null" in ok2)
        check("10e. contrato roto → ApiValidationError", "contrato-roto" in ok2)
        check("10f. hang → ApiTimeoutError", "hang.timeout" in ok2)
    finally:
        trap_proc.terminate()
        trap_proc.wait(timeout=10)

    # 10g. POST sin reintento (contador)
    with open(f"{WORK}/trap2.mjs", "w") as f:
        f.write(
            "import http from 'node:http';\n"
            "let postHits = 0;\n"
            "const s = http.createServer((req, res) => {\n"
            "  if (req.url.startsWith('/post503')) { postHits++; res.writeHead(503); res.end('no'); }\n"
            "  else if (req.url === '/hits') { res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({postHits})); }\n"
            "  else { res.writeHead(404); res.end(); }\n"
            "});\n"
            "s.listen(8905, '127.0.0.1', () => console.log('UP'));\n"
        )
    trap2 = subprocess.Popen(["node", f"{WORK}/trap2.mjs"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        wait_port("http://127.0.0.1:8905/hits")
        with open(f"{WORK}/postrun.mjs", "w") as f:
            f.write(
                "import { createApiClient } from './api_client.js';\n"
                "const c = createApiClient({ baseUrl: 'http://127.0.0.1:8905', retries: 3 });\n"
                "try { await c.request('POST', '/post503', null, {}); } catch (e) {}\n"
            )
        subprocess.run(["node", f"{WORK}/postrun.mjs"], capture_output=True, timeout=30, cwd=WORK)
        import urllib.request
        hits = json.loads(urllib.request.urlopen("http://127.0.0.1:8905/hits", timeout=5).read())["postHits"]
        check("10g. POST 503 NO se reintenta (1 hit con retries=3)", hits == 1, f"hits={hits}")
    finally:
        trap2.terminate()
        trap2.wait(timeout=10)

    # 11. demo.ts read-only por defecto; --write incluye POST
    subprocess.run([TSC, f"{WORK}/demo.ts", "--outDir", WORK, "--target", "ES2022",
                    "--module", "NodeNext", "--moduleResolution", "NodeNext",
                    "--typeRoots", "/tmp/tstypes/node_modules/@types", "--types", "node"],
                   check=True, timeout=120)
    r = subprocess.run(["node", f"{WORK}/demo.js"], capture_output=True, text=True, timeout=120, cwd=WORK)
    n_ok = len([l for l in r.stdout.splitlines() if l.startswith("OK  ")])
    n_fail = len([l for l in r.stdout.splitlines() if l.startswith("FAIL ")])
    omitted = "omitidas" in r.stdout
    check("11. demo read-only: solo GET, POST omitido, exit 0",
          r.returncode == 0 and n_ok >= 4 and n_fail == 0 and omitted,
          f"ok={n_ok} fail={n_fail} exit={r.returncode}")
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write"], capture_output=True, text=True, timeout=120, cwd=WORK)
    n_ok_w = len([l for l in r.stdout.splitlines() if l.startswith("OK  ")])
    has_write = any("[write]" in l for l in r.stdout.splitlines())
    check("12. demo --write: incluye el POST (204 → null)",
          r.returncode == 0 and n_ok_w == n_ok + 1 and has_write,
          f"ok={n_ok_w} exit={r.returncode}")

    # 13. demo.mjs (JS) read-only
    demo_js = open(f"{WORK}/js_demo.mjs").read().replace('./api_client.mjs', './js_api_client.mjs')
    open(f"{WORK}/js_demo.mjs", "w").write(demo_js)
    r = subprocess.run(["node", f"{WORK}/js_demo.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK)
    js_fail = len([l for l in r.stdout.splitlines() if l.startswith("FAIL ")])
    check("13. demo.mjs (JS) read-only: exit 0, sin escrituras",
          r.returncode == 0 and js_fail == 0 and "omitidas" in r.stdout, (r.stdout or r.stderr)[:150])

    # 14. README honesto
    readme = subprocess.run(["node", "-e",
        "import('file://" + CORE + "/codegen.js').then(async cg => {"
        "const { Project, HttpCall } = await import('file://" + CORE + "/model.js');"
        "const calls = [new HttpCall({ method: 'POST', url: 'http://x/api/views', status: 204, requestBody: '{}', requestBodyType: 'json' })];"
        "const p = new Project({ name: 'T', calls });"
        "process.stdout.write(cg.genReadme(p, 'typescript')[0].content); })"],
        capture_output=True, text=True, timeout=60).stdout
    check("14. README documenta el 204 y no advierte credenciales inexistentes",
          "204" in readme and "incrustadas" not in readme)

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n=== E2E TYPESCRIPT: {passed}/{len(results)} PASAN ===")
    with open(f"{WORK}/results.json", "w") as f:
        json.dump([{"check": n, "pass": ok, "info": e} for n, ok, e in results], f, indent=2, ensure_ascii=False)
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
