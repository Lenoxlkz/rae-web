"""E2E del generador TypeScript de rae-web (arquitectura endurecida v2).

Valida el contrato de producción del cliente generado tras la revisión 2:
 1. Genera api_client.ts + demo.ts con el MISMO core que usa la web, con el
    proyecto del caso real del ZIP "Sin_nombre (1)": variantes de /api/mangas,
    subsecciones por slug (/reviews, /read-chapters, /reactions, /list-stats,
    /comments), endpoint fijo /api/mangas/nova…, slug de capítulo, POST
    /api/views (204) y POST /api/{api}/public.
 2. tsc --strict (ES2022/NodeNext) sin errores — incluidas las 4 operaciones
    con cuerpo observado {} (el bloqueante de 8 errores TS2552 de la revisión).
 3. EJECUTA el cliente contra la API demo real (RAE_BASE_URL para staging):
    - GET JSON validado; consolidación; 204/304 → null.
    - Bloqueante: las ops con cuerpo {} tienen interface y devuelven objetos.
    - setBaseUrl() FUNCIONA para las funciones exportadas (cliente lazy).
    - createApiClient() → ApiClient con TODAS las ops como métodos.
    - Timeout cubre la LECTURA del cuerpo (cabeceras inmediatas + cuerpo
      colgado → ApiTimeoutError, no un hang indefinido).
    - Reintentos GET 502→200; protocolos no http/https y allowHosts.
 4. demo.ts: read-only por defecto; --write pide confirmación (sin TTY
    aborta con exit 1); --write --yes ejecuta los POST solo con
    RAE_CONFIRM_WRITES=1 (R3-4).

Requisitos: demo_site.py (8901) corriendo; TypeScript en /tmp/tstypes;
fixture: scripts/e2e_ts_fixture.mjs.
"""
import json
import os
import re
import subprocess
import sys

WORK = "/tmp/rae-e2e-typescript"
CORE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs/js/core")
FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "e2e_ts_fixture.mjs")
TSC = "/tmp/tstypes/node_modules/.bin/tsc"
TSC_FLAGS = ["--noEmit", "--target", "ES2022", "--module", "NodeNext",
             "--moduleResolution", "NodeNext", "--lib", "ES2022,DOM",
             "--typeRoots", "/tmp/tstypes/node_modules/@types", "--types", "node", "--strict"]
DEMO = "http://127.0.0.1:8901"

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
    # 1. generar el cliente del caso real (ZIP 2)
    subprocess.run(["node", FIXTURE, WORK], capture_output=True, text=True, timeout=60)
    check("1. cliente TS + demo.ts generados (caso ZIP 2: nova, chapter-reports)",
          os.path.exists(f"{WORK}/api_client.ts") and os.path.exists(f"{WORK}/demo.ts"))

    code = open(f"{WORK}/api_client.ts").read()
    n_fns = code.count("export async function")
    decl = set(re.findall(r"export (?:interface|type) (\w+Response)", code))
    refs = set(re.findall(r"Promise<(\w+Response)>", code))
    check("1b. BLOQUEANTE: TODAS las interfaces declaradas (refs ⊆ decl) y Nova fusionada (R5)",
          n_fns == 13 and refs <= decl and "GetApiMangasReactionsByMangaResponse" in decl
          and "getApiMangasNovaReactions" not in code and "__either" in code,
          f"fx={n_fns} decl={len(decl)} refs={len(refs)}")
    check("1c. cuerpo {} → Record<string, unknown> + SHAPE __empty_object",
          "Record<string, unknown>" in code and '"__empty_object"' in code)

    # 2. tsc --strict (el bloqueante eran 8 errores TS2552)
    r = subprocess.run([TSC] + TSC_FLAGS + [f"{WORK}/api_client.ts", f"{WORK}/demo.ts"],
                       capture_output=True, text=True, timeout=120)
    check("2. tsc --strict pasa sin errores (antes: 8 errores TS2552)",
          r.returncode == 0, (r.stdout or r.stderr)[:300])

    # 3. ejecución real contra la API demo
    subprocess.run([TSC, f"{WORK}/api_client.ts", "--outDir", WORK,
                    "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext",
                    "--typeRoots", "/tmp/tstypes/node_modules/@types", "--types", "node"],
                   check=True, timeout=120)
    runner = (
        "import { createApiClient, setBaseUrl, ApiError, ApiTimeoutError, getApiMangas, getApiMangasReactionsByManga } from './api_client.js';\n"
        "const out = [];\n"
        "setBaseUrl('http://127.0.0.1:8901');\n"
        "const g = await getApiMangas({ order: 'new' });\n"
        "out.push(['setBaseUrl-antes-de-llamar', g && Array.isArray(g.data)]);\n"
        "setBaseUrl('http://127.0.0.1:8901/');\n"
        "const g2 = await getApiMangas({ order: 'new' });\n"
        "out.push(['setBaseUrl-cambio-posterior', g2 && Array.isArray(g2.data)]);\n"
        "const api = createApiClient({ baseUrl: 'http://127.0.0.1:8901' });\n"
        "const c1 = await api.getApiMangas({ order: 'new', perPage: '12' });\n"
        "const c2 = await api.getApiMangasByManga({ manga: 'nova' });\n"
        "out.push(['client.metodos-operaciones', c1 && c2 && Array.isArray(c1.data)]);\n"
        "const rx = await getApiMangasReactionsByManga({ manga: 'one-piece' });\n"
        "out.push(['cuerpo-vacio-ok', rx !== null && typeof rx === 'object']);\n"
        "const rxc = await api.getApiMangasReactionsByManga({ manga: 'one-piece' });\n"
        "out.push(['cuerpo-vacio-metodo', rxc !== null && typeof rxc === 'object']);\n"
        "for (const [name, ok] of out) console.log((ok ? 'OK ' : 'BAD') + ' ' + name);\n"
    )
    with open(f"{WORK}/runner.mjs", "w") as f:
        f.write(runner)
    r = subprocess.run(["node", f"{WORK}/runner.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK)
    ok_names = set(l[3:].strip() for l in r.stdout.splitlines() if l.startswith("OK "))
    bad = [l[4:].strip() for l in r.stdout.splitlines() if l.startswith("BAD")]
    check("3. setBaseUrl() funciona antes de la primera llamada", "setBaseUrl-antes-de-llamar" in ok_names, (r.stdout or r.stderr)[:200])
    check("4. setBaseUrl() re-leído en cada llamada (cliente lazy)", "setBaseUrl-cambio-posterior" in ok_names, "; ".join(bad))
    check("5. createApiClient().getApiMangas / ByManga({manga:'nova'}) fusionada (ops como métodos)", "client.metodos-operaciones" in ok_names)
    check("6. BLOQUEANTE: op con cuerpo {} valida y devuelve objeto", "cuerpo-vacio-ok" in ok_names and "cuerpo-vacio-metodo" in ok_names)

    # 3b. servidores trampa: timeout de lectura, retries, protocolos
    with open(f"{WORK}/trap.mjs", "w") as f:
        f.write(
            "import http from 'node:http';\n"
            "let hits = 0;\n"
            "const s = http.createServer((req, res) => {\n"
            "  if (req.url.startsWith('/slowbody')) {\n"
            "    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '9999' });\n"
            "    res.write('{\"data\":');\n"
            "  } else if (req.url.startsWith('/retry')) {\n"
            "    hits++; if (hits === 1) { res.writeHead(502); res.end('bad'); } else { res.writeHead(200, {'content-type': 'application/json'}); res.end('{\"ok\": true}'); }\n"
            "  } else { res.writeHead(404); res.end(); }\n"
            "});\n"
            "s.listen(8902, '127.0.0.1', () => console.log('TRAP_UP'));\n"
        )
    trap_proc = subprocess.Popen(["node", f"{WORK}/trap.mjs"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        wait_port("http://127.0.0.1:8902/x")
        with open(f"{WORK}/mut.mjs", "w") as f:
            f.write(
                "import { createApiClient, ApiTimeoutError } from './api_client.js';\n"
                "const out = [];\n"
                "const slow = createApiClient({ baseUrl: 'http://127.0.0.1:8902', timeoutMs: 500, retries: 0 });\n"
                "const t0 = Date.now();\n"
                "try { await slow.request('GET', '/slowbody', null, {}); out.push(['timeout-lectura-cuerpo', false]); }\n"
                "catch (e) { const ms = Date.now() - t0; out.push(['timeout-lectura-cuerpo', e instanceof ApiTimeoutError && ms >= 450 && ms < 2500]); }\n"
                "const c = createApiClient({ baseUrl: 'http://127.0.0.1:8902', retries: 2 });\n"
                "const r = await c.request('GET', '/retry', null, {});\n"
                "out.push(['retries-502-200', r && r.ok === true]);\n"
                "try { createApiClient({ baseUrl: 'ftp://x.dev' }); out.push(['protocolo-rechazado', false]); }\n"
                "catch (e) { out.push(['protocolo-rechazado', /Protocolo no permitido/.test(e.message)]); }\n"
                "try { createApiClient({ baseUrl: 'http://evil.dev', allowHosts: ['127.0.0.1'] }); out.push(['allowhosts-bloquea', false]); }\n"
                "catch (e) { out.push(['allowhosts-bloquea', /Host no autorizado/.test(e.message)]); }\n"
                "for (const [name, ok] of out) console.log((ok ? 'OK ' : 'BAD') + ' ' + name);\n"
            )
        r = subprocess.run(["node", f"{WORK}/mut.mjs"], capture_output=True, text=True, timeout=60, cwd=WORK)
        ok2 = set(l[3:].strip() for l in r.stdout.splitlines() if l.startswith("OK "))
        bad2 = [l[4:].strip() for l in r.stdout.splitlines() if l.startswith("BAD")]
        check("7. timeout cubre la LECTURA del cuerpo (hang → ApiTimeoutError)", "timeout-lectura-cuerpo" in ok2, "; ".join(bad2))
        check("8. retries: GET 502→200 en 2.º intento", "retries-502-200" in ok2)
        check("9. protocolos no http/https rechazados", "protocolo-rechazado" in ok2)
        check("10. allowHosts bloquea hosts fuera de la lista", "allowhosts-bloquea" in ok2)
    finally:
        trap_proc.terminate()
        trap_proc.wait(timeout=10)

    # 4. demo: read-only / --write sin TTY / --write --yes
    subprocess.run([TSC, f"{WORK}/demo.ts", "--outDir", WORK, "--target", "ES2022",
                    "--module", "NodeNext", "--moduleResolution", "NodeNext",
                    "--typeRoots", "/tmp/tstypes/node_modules/@types", "--types", "node"],
                   check=True, timeout=120)
    env = {**os.environ, "RAE_BASE_URL": DEMO}
    r = subprocess.run(["node", f"{WORK}/demo.js"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env)
    n_ok = len([l for l in r.stdout.splitlines() if l.startswith("OK  ")])
    n_fail = len([l for l in r.stdout.splitlines() if l.startswith("FAIL ")])
    check("11. demo read-only (smoke corto): GETs OK, 2 POST omitidos, exit 0",
          r.returncode == 0 and n_ok >= 8 and n_fail == 0 and "omitidas" in r.stdout,
          f"ok={n_ok} fail={n_fail} exit={r.returncode}")
    # R8: --full recorre todas las lecturas; sin RAE_BASE_URL avisa de producción
    r_full = subprocess.run(["node", f"{WORK}/demo.js", "--full"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env)
    n_ok_full = len([l for l in r_full.stdout.splitlines() if l.startswith("OK  ")])
    check("11b. demo --full: todas las lecturas (>= corto) y aviso sin RAE_BASE_URL",
          r_full.returncode == 0 and n_ok_full >= n_ok and "PRODUCCIÓN" in subprocess.run(
              ["node", f"{WORK}/demo.js"], capture_output=True, text=True, timeout=60,
              cwd=WORK, stdin=subprocess.DEVNULL,
              env={**os.environ, "RAE_BASE_URL": ""}).stderr,
          f"corto={n_ok} full={n_ok_full}")
    # R10: env lleva RAE_EXTERNAL_WRITES=1 para que la write externa no aborte
    # antes: el paso mide la TTY (sin --yes), igual que antes
    env = {**env, "RAE_EXTERNAL_WRITES": "1"}
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env)
    check("12. demo --write SIN TTY: lista las escrituras y aborta (exit 1)",
          r.returncode == 1 and "--yes" in r.stdout and "ESCRITURAS" in r.stdout,
          f"exit={r.returncode}")
    # R3-4: --yes ignorado sin RAE_CONFIRM_WRITES (aborta como sin --yes)
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write", "--yes"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env)
    check("13a. demo --write --yes SIN RAE_CONFIRM_WRITES: --yes ignorado, aborta exit 1",
          r.returncode == 1 and "RAE_CONFIRM_WRITES" in (r.stdout + r.stderr),
          f"exit={r.returncode}")
    # R9: --write contra PRODUCCIÓN se bloquea (sin RAE_BASE_URL, el demo
    # apunta al host real capturado; las escrituras deben negarse a menos que
    # el usuario asuma el riesgo con RAE_WRITES_TO_PRODUCTION=1)
    # R9: sin RAE_BASE_URL, el destino es el host del proyecto (= su
    # "producción" capturada): --write debe bloquearse y documentar el hatch.
    # Limpiar el entorno heredado para que nada lo desactive.
    env_prod = {k: v for k, v in os.environ.items() if not k.startswith("RAE_")}
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env_prod)
    check("16. demo --write a PRODUCCIÓN (sin RAE_BASE_URL): bloqueado con exit 1 + escape hatch documentado",
          r.returncode == 1 and "bloqueado" in (r.stdout + r.stderr) and "RAE_WRITES_TO_PRODUCTION" in (r.stdout + r.stderr),
          f"exit={r.returncode} out={(r.stdout or r.stderr)[:150]}")
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write", "--yes"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env_prod)
    check("16b. --write --yes a producción: TAMBIÉN bloqueado (el hatch no es --yes)",
          r.returncode == 1 and "bloqueado" in (r.stdout + r.stderr) and "--yes" in (r.stdout + r.stderr),
          f"exit={r.returncode}")
    # 16c: el escape hatch explícito permite pasar el bloqueo (llega a la TTY y aborta ahí)
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write", "--yes"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL,
                        env={**env_prod, "RAE_WRITES_TO_PRODUCTION": "1", "RAE_CONFIRM_WRITES": "1", "RAE_EXTERNAL_WRITES": "1"})
    # el hatch pasa el BLOQUEO: el flujo llega a ejecutar (pide TTY o corre
    # las escrituras). El exit code final depende de la red: desde el sandbox
    # el host real no responde, así que se acepta "sin mensaje de bloqueo" y
    # con el listado de ESCRITURAS o el [write] en marcha.
    out16c = r.stdout + r.stderr
    check("16c. RAE_WRITES_TO_PRODUCTION=1 --write --yes: el hatch pasa el bloqueo (ejecuta)",
          "bloqueado" not in out16c and ("destinos FINALES" in out16c or "[write]" in out16c or "OK  " in out16c),
          f"exit={r.returncode} out={out16c[:150]}")

    # ---- R10: escrituras externas contenidas ----
    # 17: staging NO redirige la escritura externa: sin autorización, aborta.
    #     Con RAE_BASE_URL al staging local, el POST a external-demo.dev va a
    #     SU host: el bloqueo externo debe abortar ANTES de confirmar.
    env_stg2 = {**os.environ, "RAE_BASE_URL": "http://127.0.0.1:8902"}
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env_stg2)
    out17 = r.stdout + r.stderr
    check("17. staging + --write: la escritura EXTERNA se bloquea (no escapa del staging)",
          r.returncode == 1 and "destinos EXTERNOS" in out17 and "external-demo.dev" in out17 and "RAE_EXTERNAL_WRITES" in out17,
          f"exit={r.returncode} out={out17[:180]}")
    # 17b: con el hatch, la externa pasa al listado con SU destino real
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL,
                        env={**env_stg2, "RAE_EXTERNAL_WRITES": "1"})
    out17b = r.stdout + r.stderr
    check("17b. + RAE_EXTERNAL_WRITES=1: prompt con destinos FINALES (externa a SU host, base a staging)",
          "destinos FINALES" in out17b and "external-demo.dev/gd/" in out17b and "→ https://external-demo.dev" in out17b
          and any("→ http://127.0.0.1:8902" in l for l in out17b.splitlines()),
          f"exit={r.returncode} out={out17b[:200]}")
    env_yes = {**os.environ, "RAE_BASE_URL": DEMO, "RAE_CONFIRM_WRITES": "1", "RAE_EXTERNAL_WRITES": "1"}
    r = subprocess.run(["node", f"{WORK}/demo.js", "--write", "--yes", "--full"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env_yes)
    n_ok_w = len([l for l in r.stdout.splitlines() if l.startswith("OK  ")])
    has_write = any("[write]" in l for l in r.stdout.splitlines())
    # R10: con la write externa en el fixture, la externa va a SU host real
    # (sin red desde el sandbox → FAIL); las internas van al staging local y
    # deben completar. El exit 0 solo es alcanzable sin externas: se exige
    # >=18 OK, [write] presente y que la única FAIL sea la externa.
    n_fail_ext = len([l for l in r.stdout.splitlines() if l.startswith("FAIL") and "external-demo.dev" in l])
    n_fail_total = len([l for l in r.stdout.splitlines() if l.startswith("FAIL")])
    check("13b. demo --write --yes --full CON RAE_CONFIRM_WRITES=1: 18 ops incl. los 2 POST (externa tolerada)",
          n_ok_w >= 18 and has_write and n_fail_total == n_fail_ext,
          f"ok={n_ok_w} exit={r.returncode} fails={n_fail_total} (externa={n_fail_ext})")

    # 5. demo.mjs (JS) con los mismos fixes
    gen_js = (
        "import { writeFileSync } from 'node:fs';\n"
        "const { Project, HttpCall } = await import('file://" + CORE + "/model.js');\n"
        "const cg = await import('file://" + CORE + "/codegen.js');\n"
        "const base = 'http://127.0.0.1:8901';\n"
        "const calls = [\n"
        "  new HttpCall({ method: 'GET', url: base + '/api/mangas?order=new', query: { order: 'new' }, status: 200, mimeType: 'application/json',\n"
        "    responseBody: '{\"data\": [{\"id\": 1, \"slug\": \"s\", \"title\": \"T\"}], \"meta\": {\"total\": 1}}' }),\n"
        "  new HttpCall({ method: 'POST', url: base + '/api/views', status: 204, requestBody: '{\"slug\": \"x\"}', requestBodyType: 'json' }),\n"
        "];\n"
        "const p = new Project({ name: 'JS', calls });\n"
        "for (const f of cg.GENERATORS.javascript.gen(p)) writeFileSync('" + WORK + "/js_' + f.name, f.content);\n"
        "console.log('OK');\n"
    )
    with open(f"{WORK}/genjs.mjs", "w") as f:
        f.write(gen_js)
    subprocess.run(["node", f"{WORK}/genjs.mjs"], capture_output=True, text=True, timeout=60)
    # el demo importa ./api_client.mjs; el E2E lo renombró a js_api_client.mjs
    dj = open(f"{WORK}/js_demo.mjs").read().replace("./api_client.mjs", "./js_api_client.mjs")
    open(f"{WORK}/js_demo.mjs", "w").write(dj)
    r = subprocess.run(["node", f"{WORK}/js_demo.mjs"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env)
    check("14. demo.mjs (JS) read-only: exit 0, escritura omitida",
          r.returncode == 0 and "omitidas" in r.stdout, (r.stdout or r.stderr)[:150])
    # R9: staging distinto del host del proyecto, para no chocar con el
    # bloqueo de escrituras a producción (host del proyecto == 8901 == DEMO)
    env_stg = {**os.environ, "RAE_BASE_URL": "http://127.0.0.1:8902"}
    r = subprocess.run(["node", f"{WORK}/js_demo.mjs", "--write"], capture_output=True, text=True, timeout=120, cwd=WORK, stdin=subprocess.DEVNULL, env=env_stg)
    check("15. demo.mjs --write sin TTY (staging 8902): aborta con exit 1", r.returncode == 1 and "--yes" in r.stdout, f"exit={r.returncode} out={(r.stdout or '')[:120]}")

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n=== E2E TYPESCRIPT v2: {passed}/{len(results)} PASAN ===")
    with open(f"{WORK}/results.json", "w") as f:
        json.dump([{"check": n, "pass": ok, "info": e} for n, ok, e in results], f, indent=2, ensure_ascii=False)
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
