# rae-web · La web que convierte webs en APIs

[![Estado de pruebas](https://img.shields.io/badge/tests-58%2F58-pass-green)]() [![Licencia](https://img.shields.io/badge/license-MIT-blue)]() [![Android](https://img.shields.io/badge/Android-first-3DDC84?logo=android&logoColor=white)]()

**rae-web** es una plataforma web de código abierto que convierte el tráfico de cualquier sitio web en un **cliente API listo para producción**, sin agentes de IA, sin instalar nada y sin conocimientos avanzados. Es la evolución web y manual de [reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) (kalil0321, MIT), con [Obscura](https://github.com/h4ckf0r0day/obscura) (h4ckf0r0day, Apache-2.0) como motor de navegador ligero opcional.

> **La idea clave**: toda web que ves ya tiene una API escondida por detrás — es con lo que la propia página pide sus datos. rae-web te deja capturar ese tráfico (cURL, HAR o captura en vivo) y lo convierte en código limpio en **Python, JavaScript, TypeScript, Go, Java, C#, PHP, Ruby, C, PowerShell** u **OpenAPI 3.0**. Como el cliente usa la misma API que la web, **no se rompe cuando la rediseñan** (a diferencia de un scraper).

---

## Contenido

- [Por qué no es un scraper](#por-qué-no-es-un-scraper)
- [Inicio rápido](#inicio-rápido)
- [Los 4 pasos](#los-4-pasos)
- [Captura en vivo con Obscura (opcional)](#captura-en-vivo-con-obscura-opcional)
- [Despliegue](#despliegue)
- [API del servidor de captura](#api-del-servidor-de-captura)
- [Arquitectura](docs/ARCHITECTURE.md)
- [Seguridad](SECURITY.md)
- [Créditos y licencias](#créditos-y-licencias)

---

## ¿Por qué no es un scraper?

| | Scraper | Cliente generado por rae-web |
|---|---|---|
| Qué lee | El diseño de la página (HTML/CSS) | La API interna que la web ya usa |
| Si rediseñan el sitio | Se rompe | Sigue funcionando |
| Si cambian un botón | Se rompe | Le da igual |
| Datos | Copiados a mano, sin estructura | JSON ordenado, tipado y con autenticación incluida |

## Inicio rápido

### Solo la web (no necesitas nada más)

1. Descarga este repositorio o solo la carpeta [`docs/`](docs/).
2. Abre `docs/index.html` en tu navegador — **o publícala en cualquier hosting estático** (GitHub Pages, Netlify, Vercel, un servidor nginx…).
3. No hay paso 3. La web funciona 100% en tu dispositivo: el tráfico que pegas **nunca sale de tu navegador**.

### Con captura en vivo (opcional, autoalojado)

```bash
cd server
pip install -r requirements.txt
python -m playwright install chromium --with-deps

# si tienes Obscura (recomendado: ~70 MB, sin Chromium):
#   descárgalo de https://github.com/h4ckf0r0day/obscura/releases
obscura serve --port 9333 &           # motor de navegador en Rust
RAE_OBSCURA_WS=ws://127.0.0.1:9333/devtools/browser \
uvicorn app.main:app --port 8000     # servidor de captura
```

Luego en la web: pestaña **Capturar** → URL de tu servidor → la web a capturar → **Iniciar captura**.

## Los 4 pasos

1. **Capturar** — Pega un comando *Copiar como cURL* de DevTools, un archivo HAR exportado, o usa la captura en vivo con tu servidor.
2. **Curar** — Marca qué llamadas se convierten en funciones. Ponles nombre. Elige "Solo API" para filtrar ruido.
3. **Generar** — Elige el lenguaje. Obtén el cliente con las credenciales ya incrustadas (convención rae: cero configuración).
4. **Descargar** — Copia al portapapeles, descarga el archivo o el ZIP completo (cliente + README + OpenAPI + project.json).

### Cómo copiar un cURL desde el móvil

En Chrome de Android no hay DevTools visibles, así que tienes 3 caminos:
- **Chrome → ⋮ → "Herramientas para desarrolladores"** (disponible en versiones recientes con el flag `chrome://flags#enable-devtools-on-devices`), o
- Conecta el móvil a un PC con USB y usa `chrome://inspect`, o
- Usa la **pestaña Capturar** de rae-web con tu propio servidor de captura (no necesitas DevTools en absoluto).

## Captura en vivo con Obscura (opcional)

Una web estática no puede ejecutar un navegador. Para eso existe el **servidor de captura** (`server/`), que usa **Obscura** — un navegador headless en Rust, sin proceso Chromium — como motor:

- Obscura expone el **Chrome DevTools Protocol** (puerto 9222/9333) y ejecuta JavaScript vía V8.
- El servidor FastAPI se conecta con Playwright **solo como cliente de protocolo** (`connectOverCDP`), graba las peticiones XHR/fetch de la página y las devuelve en el formato de rae-web (o como HAR 1.2).
- Si Obscura no está disponible, cae automáticamente a Chromium/Playwright.

```
[Android]          [tu servidor]              [Obscura]
  rae-web  ──────▶  FastAPI  ─────connectOverCDP────▶  CDP :9333
  (estática)         :8000                          (Rust, V8, ~70 MB)
                        │
                        ▼
                   llamadas JSON / HAR  ──▶  generadores (mismo core que la web)
```

## Despliegue

- **La web** (`docs/`) es 100% estática: GitHub Pages, Netlify, Vercel, nginx, o `python -m http.server`. Ver [docs/DEPLOY.md](docs/DEPLOY.md).
- **El servidor** (`server/`) incluye `Dockerfile` y `docker-compose.yml` (Obscura + FastAPI). Ver [docs/DEPLOY.md](docs/DEPLOY.md).

## API del servidor de captura

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/api/health` | Healthcheck |
| `POST` | `/api/capture/start` | `{url, engine, wait_ms, max_calls}` → `{session_id}` |
| `GET` | `/api/capture/{sid}` | Estado + llamadas capturadas |
| `GET` | `/api/capture/{sid}/har` | HAR 1.2 descargable |
| `POST` | `/api/capture/{sid}/stop` | Detener sesión |
| `DELETE` | `/api/capture/{sid}` | Eliminar sesión |

Motores: `auto` (Obscura→respaldo Playwright), `obscura`, `playwright`, `mock` (pruebas).

## Pruebas

```bash
# core compartido (parsers, 11 generadores, ZIP)
node --test tests/core.test.mjs          # 30 tests

# servidor (mock, SSRF, HAR, sesiones)
cd server && python -m pytest tests/ -q  # 10 tests

# E2E UI móvil 375px (16 checks, genera capturas)
python scripts/e2e_ui.py                 # requiere playwright + chromium

# E2E servidor con Obscura real (12 checks)
python scripts/demo_site.py &            # sitio de prueba
tools/obscura serve --port 9333 &        # motor real
python scripts/e2e_server.py
```

Resultado verificado en este repositorio: **58 checks automáticos en verde** + 4 clientes generados (Python, JavaScript, C, Java) **ejecutados de verdad** contra la API capturada.

## Créditos y licencias

- **rae-web** (este repositorio): MIT.
- [**reverse-api-engineer**](https://github.com/kalil0321/reverse-api-engineer) de kalil0321 (MIT): la idea original, las convenciones de generación (credenciales incrustadas, función por endpoint) y la inspiración del flujo captura→curación→cliente.
- [**Obscura**](https://github.com/h4ckf0r0day/obscura) de h4ckf0r0day (Apache-2.0): el navegador headless en Rust con CDP que usamos como motor ligero.

Ver [NOTICE](NOTICE) para los avisos de atribución requeridos por Apache-2.0.

---

# rae-web · The web that turns websites into APIs (English)

**rae-web** is an open-source web platform that turns any website's traffic into a **production-ready API client** — no AI agents, no installation, no advanced skills. It is the manual, web-based evolution of [reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) (MIT), with [Obscura](https://github.com/h4ckf0r0day/obscura) (Apache-2.0) as an optional lightweight browser engine.

**Key insight**: every website you see already has a hidden API behind it — the one the page itself uses to fetch its data. rae-web lets you capture that traffic (cURL, HAR, or live capture) and turns it into clean code in **Python, JavaScript, TypeScript, Go, Java, C#, PHP, Ruby, C, PowerShell** or **OpenAPI 3.0**. Because the client uses the same API as the website, **it does not break when the site is redesigned** (unlike a scraper).

The static web app (`docs/`) runs 100% in your browser — pasted traffic never leaves your device. The optional capture server (`server/`) self-hosts live capture using Obscura, a Rust headless browser (no Chromium process) that speaks the Chrome DevTools Protocol; Playwright connects purely as a protocol client.

Tested end-to-end: 58 automated checks green, plus 4 generated clients (Python, JS, C, Java) actually executed against the captured API. Quick start and deployment guides above (in Spanish) — the interface ships in Spanish and English (🌐 button).

## English quick start

```bash
# static app: just open docs/index.html or host docs/ anywhere
# optional live-capture server:
cd server && pip install -r requirements.txt
python -m playwright install chromium --with-deps
obscura serve --port 9333 &
RAE_OBSCURA_WS=ws://127.0.0.1:9333/devtools/browser uvicorn app.main:app --port 8000
```

Then in the app: **Capture tab** → your server URL → target website → **Start capture**.
