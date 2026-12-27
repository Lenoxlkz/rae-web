"""E2E de la UI móvil de rae-web a 375px (viewport Android).

Flujo completo del usuario con evidencia:
 1. Cargar la app desde archivo local (file:// no soporta módulos -> servidor http).
 2. Verificar título y elementos clave.
 3. Pegar cURL de ejemplo y pulsar "Probar con ejemplo" + "Importar".
 4. Verificar que navega a Curar y muestra la llamada.
 5. Marcar/desmarcar, renombrar endpoint.
 6. Ir a Generar, elegir Python, generar y verificar código.
 7. Descargar ZIP y validar con unzip.
 8. Cambiar idioma a EN y verificar textos.
 9. Guardar proyecto y verlo en Guardados.
10. Capturas de pantalla en cada paso (evidencia).

Salida: PASS/FAIL + capturas en /tmp/rae-e2e-ui/
"""
import json
import os
import subprocess
import sys
import zipfile
import io

from playwright.sync_api import sync_playwright

APP_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs")
SHOTS = "/tmp/rae-e2e-ui"
PORT = 8923

os.makedirs(SHOTS, exist_ok=True)

results = []

def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))
    print(f"{'PASS' if cond else 'FAIL'} · {name}" + (f" · {extra}" if extra else ""))


def main():
    # servidor estático simple
    import http.server, threading, functools
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=APP_DIR)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        # Contexto Android: 375x667 (Pixel aproximado), touch, UA móvil
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(
            viewport={"width": 375, "height": 667},
            is_mobile=True,
            has_touch=True,
            device_scale_factor=2,
            user_agent="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            permissions=["clipboard-read", "clipboard-write"],
        )
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

        page.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="networkidle")
        page.wait_for_timeout(600)

        check("1. app carga sin errores JS", not errors, "; ".join(errors[:3]))
        check("2. título en español", "rae-web" in page.title() or "rae-web" in page.inner_text("#app-title"))
        page.screenshot(path=f"{SHOTS}/01-inicio.png")

        # --- pestaña cURL: ejemplo + importar ---
        page.click("#btn-demo-curl")
        page.wait_for_timeout(200)
        check("3. botón ejemplo llena textarea", "curl" in page.input_value("#curl-input"))
        page.click("#btn-parse-curl")
        page.wait_for_timeout(400)
        check("4. navega a Curar tras importar", "active" in (page.locator("#screen-curate").get_attribute("class") or ""))
        page.screenshot(path=f"{SHOTS}/02-curar.png")

        # --- curación ---
        check("5. la llamada aparece en la lista", page.locator(".call-item").count() == 1)
        # abrir detalle con doble tap y renombrar endpoint
        page.locator(".call-item .call-row").dblclick()
        page.wait_for_timeout(250)
        page.screenshot(path=f"{SHOTS}/03-detalle.png")
        check("6. detalle expandido con doble tap", "open" in (page.locator(".call-detail").first.get_attribute("class") or ""))
        page.fill(".call-detail .name-input", "listar_productos")
        page.wait_for_timeout(200)

        # --- generar ---
        page.click('[data-nav="generate"]')
        page.wait_for_timeout(250)
        check("7. pantalla Generar visible", "active" in page.locator("#screen-generate").get_attribute("class"))
        # asegurar llamada seleccionada (el doble tap del paso 6 alterna 2 veces)
        page.click('[data-nav="curate"]')
        page.click("#btn-select-all")
        page.wait_for_timeout(150)
        page.click('[data-nav="generate"]')
        page.click('#lang-chips .chip:has-text("Python")')
        page.click("#btn-generate")
        page.wait_for_timeout(400)
        code = page.inner_text("#gen-files .code-block pre")
        check("8. código Python generado", "import requests" in code and "def " in code)
        page.screenshot(path=f"{SHOTS}/04-generado.png")

        # scroll horizontal nulo en 375px
        overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check("9. sin overflow horizontal a 375px", overflow <= 0, f"overflow={overflow}px")

        # --- ZIP ---
        with page.expect_download() as dl:
            page.click("#btn-download-zip")
        path = f"{SHOTS}/cliente.zip"
        dl.value.save_as(path)
        ok_zip = zipfile.is_zipfile(path)
        check("10. ZIP descargado válido", ok_zip)
        if ok_zip:
            with zipfile.ZipFile(path) as z:
                names = z.namelist()
                check("11. ZIP contiene api_client.py + README", "api_client.py" in names and "README.md" in names, str(names))
                py = z.read("api_client.py").decode()
                check("12. el Python del ZIP es ejecutable en estructura", "import requests" in py)

        # --- idioma EN ---
        page.click("#btn-lang")
        page.wait_for_timeout(300)
        check("13. textos en inglés tras cambiar idioma", "Capture" in page.inner_text('[data-nav="capture"]'))
        page.screenshot(path=f"{SHOTS}/05-english.png")
        page.click("#btn-lang")  # volver a ES

        # --- guardar proyecto ---
        page.click('[data-nav="capture"]')
        page.click("#btn-save-project")
        page.wait_for_timeout(250)
        page.click('[data-nav="saved"]')
        page.wait_for_timeout(250)
        check("14. proyecto guardado listado", page.locator(".proj-item").count() >= 1)
        page.screenshot(path=f"{SHOTS}/06-guardados.png")

        # --- HAR import e2e (archivo) ---
        har = {
            "log": {"version": "1.2", "entries": [
                {"startedDateTime": "2026-12-03T10:00:00Z", "time": 10,
                 "request": {"method": "GET", "url": "https://api.demo.com/api/products?limit=3",
                             "headers": [], "queryString": [{"name": "limit", "value": "3"}], "cookies": []},
                 "response": {"status": 200, "headers": [],
                              "content": {"mimeType": "application/json", "text": '{"items": [1]}'}}}
            ]}
        }
        har_path = f"{SHOTS}/demo.har"
        with open(har_path, "w") as f:
            json.dump(har, f)
        page.click('[data-nav="capture"]')
        page.click('.tab[data-tab="har"]')
        page.set_input_files("#har-file", har_path)
        page.click("#btn-load-har")
        page.wait_for_timeout(400)
        # ahora hay 2 llamadas (curl + har)
        page.click('[data-nav="curate"]')
        n = page.locator(".call-item").count()
        check("15. HAR importado suma llamadas", n >= 2, f"llamadas={n}")
        page.screenshot(path=f"{SHOTS}/07-har-importado.png")

        # --- R9: hosts cruzados (iframes/CDN): panel, badge y aviso de Solo API ---
        har2 = {
            "log": {"version": "1.2", "entries": [
                {"startedDateTime": "2026-12-03T10:01:00Z", "time": 10,
                 "request": {"method": "GET", "url": "https://api.demo.com/api/products?limit=3",
                             "headers": [], "queryString": [{"name": "limit", "value": "3"}], "cookies": []},
                 "response": {"status": 200, "headers": [],
                              "content": {"mimeType": "application/json", "text": '{"items": [1]}'}}},
                {"startedDateTime": "2026-12-03T10:02:00Z", "time": 10,
                 "request": {"method": "GET", "url": "https://cdn.demo.net/media/manifest.m3u8",
                             "headers": [], "queryString": [], "cookies": []},
                 "response": {"status": 200, "headers": [],
                              "content": {"mimeType": "application/json", "text": '{"seg": []}'}}},
                {"startedDateTime": "2026-12-03T10:03:00Z", "time": 10,
                 "request": {"method": "GET", "url": "https://api.demo.com/api/orders",
                             "headers": [], "queryString": [], "cookies": []},
                 "response": {"status": 200, "headers": [],
                              "content": {"mimeType": "application/json", "text": '{"data": []}'}}}
            ]}
        }
        # estado limpio y determinista antes del bloque R9
        page.click('[data-nav="capture"]')
        page.click("#btn-clear-all")
        page.wait_for_timeout(300)
        har2_path = f"{SHOTS}/cross-host.har"
        with open(har2_path, "w") as f:
            json.dump(har2, f)
        page.click('[data-nav="capture"]')
        page.click('.tab[data-tab="har"]')
        page.set_input_files("#har-file", har2_path)
        page.click("#btn-load-har")
        page.wait_for_timeout(400)
        page.click('[data-nav="curate"]')
        panel_visible = page.locator("#hosts-panel").is_visible()
        n_chips = page.locator(".host-chip").count()
        check("17. panel de dominios visible (iframes/CDN, ≥2 dominios)", panel_visible and n_chips >= 2, f"visible={panel_visible} chips={n_chips}")
        # Solo API: la del CDN (.m3u8) NO calza el filtro → toast de aviso
        page.click("#btn-select-none")   # anular selecciones residuales de pasos previos
        page.wait_for_timeout(400)
        # el toast vive 3 s: leerlo inmediatamente tras el clic
        page.click("#btn-select-api")
        page.wait_for_timeout(1200)   # el handler re-renderiza 5 filas: dar margen al toast
        toasts = page.locator(".toast").all_inner_texts()
        warned = any("otros dominios" in x or "other domains" in x for x in toasts)
        n_sel = page.locator(".call-item.sel").count()
        # la fila del CDN (.m3u8) en concreto no calza el filtro y no queda sel
        m3u8_sel = page.locator(".call-item.sel", has_text="m3u8").count()
        check("18. Solo API avisa de llamadas de otros dominios fuera del filtro", warned and n_sel >= 2 and m3u8_sel == 0, f"toasts={toasts[:2]} sel={n_sel} m3u8_sel={m3u8_sel}")
        badge = page.locator(".call-host-badge").count()
        check("19. badge 'otro dominio' en llamadas del CDN", badge >= 1, f"badges={badge}")
        page.screenshot(path=f"{SHOTS}/08-cross-host.png")
        # chip del CDN: clic selecciona SOLO sus llamadas
        page.locator(".host-chip", has_text="cdn.demo.net").first.click()
        page.wait_for_timeout(300)
        # tras el clic en el chip del CDN: SOLO su fila queda seleccionada
        n_sel_cdn = page.locator(".call-item.sel").count()
        others = page.locator(".call-item.sel .call-host-badge").count()
        check("20. chip de dominio selecciona solo las llamadas de ese host", n_sel_cdn == 1 and others == 1, f"sel={n_sel_cdn} cdn_sel={others}")
        page.screenshot(path=f"{SHOTS}/09-chip-click.png")

        # errores JS acumulados al final
        check("16. cero errores de consola en todo el flujo", not errors, "; ".join(errors[:3]))

        # ---- service worker: bump de caché (rev10) ----
        # la web registra sw.js (cache-first): si el número de caché no sube
        # al cambiar un asset (codegen.js cambió en rev9/rev10), los
        # navegadores instalados se quedan con la versión vieja.
        page.wait_for_timeout(800)  # registrar + instalar
        sw_ok = page.evaluate("""async () => {
          const reg = await navigator.serviceWorker.ready;
          const keys = await caches.keys();
          const active = reg.active && reg.active.state;
          const codegen = await (await caches.match('js/core/codegen.js')).text();
          return {
            keys,
            active,
            hasV13: keys.includes('rae-web-v13'),
            oldGone: !keys.some(k => k !== 'rae-web-v13' && k.startsWith('rae-web-v')),
            codegenRev10: codegen.includes('ApiHostError'),
          };
        }""")
        check("21. SW activo con caché rae-web-v13 (sin servidor de captura)",
              sw_ok.get("hasV13") and sw_ok.get("oldGone") and sw_ok.get("active") == "activated",
              f"keys={sw_ok.get('keys')} active={sw_ok.get('active')}")
        check("22. el codegen.js servido desde la caché ES la rev10 (ApiHostError dentro)",
              sw_ok.get("codegenRev10"), "el generador cacheado no lleva la rev10")

        browser.close()
    httpd.shutdown()

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== E2E UI MÓVIL: {passed}/{total} PASAN ===")
    with open(f"{SHOTS}/results.json", "w") as f:
        json.dump([{ "check": n, "pass": ok, "info": e } for n, ok, e in results], f, indent=2, ensure_ascii=False)
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    main()
