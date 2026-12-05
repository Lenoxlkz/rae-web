# rae-web · La web que convierte webs en APIs

[![Licencia](https://img.shields.io/badge/license-MIT-blue)]() [![Android](https://img.shields.io/badge/Android-first-3DDC84?logo=android&logoColor=white)]() [![Pruebas](https://img.shields.io/badge/verificado-104%20checks-brightgreen)]()

**¿Para qué sirve?** Para que cualquier persona —sin saber programar ni tener una PC— pueda tomar los datos que una web ya usa por dentro y convertirlos en un **programa cliente listo para usar** en Python, JavaScript, TypeScript, Go, Java, C#, PHP, Ruby, C, PowerShell o como documento OpenAPI.

> **La idea en una frase**: toda web que ves ya tiene una API escondida por detrás; es con lo que la propia página pide sus datos. rae-web toma ese tráfico y te devuelve un cliente que usa esa misma API. Por eso **no se rompe cuando rediseñan la página** (un scraper sí se rompe, porque lee botones y colores; esto lee la API, que no cambia aunque la página se pinte de otro color).

**La web ya está publicada y lista para usar**: **https://lenoxlkz.github.io/rae-web/**

Es software libre (MIT), inspirado en [reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) de kalil0321 (MIT), con [Obscura](https://github.com/h4ckf0r0day/obscura) de h4ckf0r0day (Apache-2.0) como motor de captura opcional.

---

## Contenido

1. [Empezar en 1 minuto](#empezar-en-1-minuto)
2. [Cómo conseguir el tráfico de una web (guía completa)](#cómo-conseguir-el-tráfico-de-una-web-guía-completa)
   - [En PC con Chrome, Brave, Edge o Vivaldi](#en-pc-con-chrome-brave-edge-o-vivaldi)
   - [En Mac con Safari](#en-mac-con-safari)
   - [En Android con Chrome: eruda, el marcador mágico (sin PC)](#en-android-con-chrome-eruda-el-marcador-mágico-sin-pc)
   - [En Android con Kiwi o Lemur (plan B)](#en-android-con-kiwi-o-lemur-plan-b)
   - [¿cURL o HAR? ¿Cuál uso?](#curl-o-har-cuál-uso)
3. [Los 4 pasos de rae-web](#los-4-pasos-de-rae-web)
4. [La captura en vivo y el servidor (qué son y cuándo los necesitas)](#la-captura-en-vivo-y-el-servidor-qué-son-y-cuándo-los-necesitas)
5. [Subir el servidor a internet (Render, gratis)](#subir-el-servidor-a-internet-render-gratis)
6. [Para programadores: pruebas y API](#para-programadores-pruebas-y-api)
7. [Créditos y licencias](#créditos-y-licencias)
8. [English summary](#english-summary)

---

## Empezar en 1 minuto

Abre **https://lenoxlkz.github.io/rae-web/** en tu navegador (PC o móvil). No hay que instalar nada ni crear cuenta. Pulsa el botón **?** de la esquina si quieres ver el recorrido rápido de 4 pasos.

Todo lo que pegues en la web **se procesa dentro de tu propio navegador** y no se envía a ningún servidor. Tus tokens y cookies no salen de tu dispositivo.

---

## Cómo conseguir el tráfico de una web (guía completa)

Esta es la parte que a casi todo el mundo le cuesta encontrar la primera vez, porque cada navegador esconde la opción en un sitio distinto. Aquí está para todos:

### En PC con Chrome, Brave, Edge o Vivaldi

> Brave, Edge y Vivaldi son gemelos de Chrome por dentro, así que **los pasos son exactamente los mismos**. Donde Chrome dice "DevTools", Brave dice "Herramientas para desarrolladores" y Edge dice "Herramientas de desarrollo F12", pero está todo en el mismo lugar.

**Camino corto (teclado):** abre la web que te interesa y pulsa **`F12`**. Si F12 no funciona, prueba **`Ctrl + Shift + I`** (en Mac: `Cmd + Opción + I`).

**Camino largo (menú):** los tres puntitos `⋮` (en Vivaldi y Edge: el ícono de engranaje o el menú de la app) → **Más herramientas** → **Herramientas para desarrolladores**.

Una vez abiertas las herramientas:

1. Arriba de las herramientas hay unas pestañas: *Elements, Console, Network…* Pulsa **Network** (Red). Si no la ves, pulsa `>>` para mostrar más.
2. **Recarga la página** con `F5` para que la lista se llene de peticiones (si la abriste después de cargar, la lista sale vacía; es lo que le pasa a todo el mundo la primera vez).
3. Verás una lista de archivos con nombres. Activa el filtro **Fetch/XHR**: eso esconde imágenes y CSS y deja solo las llamadas de datos, que es lo que nos interesa.
4. Haz **clic en una petición** para verla y busca una que tenga datos útiles en la pestaña *Response/Respuesta* (JSON con la información que quieres).
5. **Haz clic derecho sobre esa petición** → **Copiar** → **Copiar como cURL (bash)**. ¡Listo, ya tienes el cURL en tu portapapeles!
6. Pégalo en rae-web, pestaña **cURL**, y pulsa **Importar**.

**¿Y el HAR que mencionan?** En esa misma lista: clic derecho en cualquier parte → **Guardar todo como HAR** (o el botón ⬇ de la barra de la pestaña Network). Eso exporta **todas** las peticiones de la página en un solo archivo. En rae-web: pestaña **HAR** → cargar el archivo → **Cargar HAR**. Ideal cuando quieres llevarte de una todo un flujo (busqué, filtré, compré) y curarlo luego con calma.

### En Mac con Safari

1. Primera vez: Safari → Ajustes → Avanzado → activa **"Mostrar menú Desarrollo"**.
2. Menú **Desarrollo** → **Mostrar inspector web** → pestaña **Red**.
3. Recarga la página, elige una petición, clic derecho → **Copiar como cURL**.

### En Android con Chrome: eruda, el marcador mágico (sin PC)

Esta es **la vía recomendada en Android**: capturas las peticiones de cualquier sitio desde tu propio Chrome, **sin PC, sin cables y sin instalar nada**. Se hace con **[eruda-plus](https://github.com/masgzy/eruda-plus)** (basado en [eruda](https://github.com/liriliri/eruda)), una consola de desarrollador para la web móvil que se abre con un marcador (bookmarklet). Vale para Chrome, Edge, Brave, Samsung Internet y cualquier navegador móvil basado en Chromium que soporte marcadores.

**Paso 1 · Crea el marcador (una sola vez, un minuto):**

1. Copia este código completo:
   ```
   javascript:(function(){var s=document.createElement('script');s.src='https://cdn.jsdelivr.net/gh/masgzy/eruda-plus@main/dist/eruda.js';s.onload=function(){eruda.init();};document.body.appendChild(s);})();
   ```
2. En Chrome, entra a cualquier página y guárdala en **favoritos** (⋮ → estrella).
3. Ve a **Favoritos**, edita el que acabas de guardar: **Nombre:** `eruda` · **URL:** borra todo y pega el código.
4. Guarda. Ya está: ese favorito ahora abre DevTools en cualquier web.

**Paso 2 · Captura las peticiones:**

1. Entra al sitio web que quieres usar.
2. Toca la barra de direcciones y escribe `eruda`. Elige la opción con el **icono de estrella** (tu favorito), **no** la búsqueda de Google.
3. Aparece el panel de DevTools (botón flotante con engranaje). Abre la pestaña **Network**.
4. Navega por el sitio — entra a un manga, a un capítulo, haz una búsqueda… lo que quieras que haga tu API — y verás las solicitudes aparecer en la lista.

**Paso 3 · Exporta el HAR (o un cURL):**

1. En el panel Network, toca el filtro **Fetch/XHR** (quedan solo las peticiones de la API).
2. Toca el **botón de descarga** para exportar el archivo **HAR**. ¡Listo!
3. Alternativa: toca una petición específica y usa **Copy as cURL** para pegarla directamente en la pestaña cURL de rae-web.

Sube ese HAR (o pega el cURL) en https://lenoxlkz.github.io/rae-web/ y genera tu cliente. Todo se procesa en tu navegador; tus tokens no salen de tu dispositivo. Y como es tu Chrome el que navega, las peticiones salen **con tus cookies, tu sesión y tu IP** — justo lo que la web espera ver.

**Si algo falla:**

| Problema | Solución |
| --- | --- |
| No aparece el panel | Ese sitio bloquea scripts externos (CSP). Prueba con un navegador que tenga DevTools, como Lemur. |
| Faltan peticiones | eruda solo ve lo que pasa **después** de abrirlo. Si recargas la página, se cierra: vuelve a tocar el favorito y repite la acción. |
| Faltan cookies de sesión | Las cookies HttpOnly no son visibles desde un script. Es una limitación del método. |
| Toqué el favorito y no pasó nada | Seguramente tocaste la búsqueda de Google. Elige la sugerencia con la estrella. |

### En Android con Kiwi o Lemur (plan B)

Si prefieres DevTools "de verdad" en pantalla (o el sitio bloquea scripts externos y eruda no abre), instala un navegador que los traiga de fábrica:

- **Kiwi Browser** (Chrome con extensiones) y **Lemur Browser** son navegadores Android basados en Chromium que **sí muestran las herramientas de desarrollador en pantalla**.
- Instala uno de ellos, abre la web que quieres capturar, menú `⋮` → busca **"Herramientas para desarrolladores"** / "DevTools" (en Kiwi: menú ⋮ → abajo; en Lemur: menú lateral o ⋮ según versión).
- Se abren las herramientas como en PC: pestaña **Network** → recarga → filtro **Fetch/XHR** → clic derecho en la petición → **Copiar → Copiar como cURL** → pégalo en rae-web.
- El truco del copy-paste dentro del móvil: mantén pulsado el cuadro de texto de rae-web → **Pegar**.

> **Resumen rápido para Android:** eruda + rae-web = todo desde el móvil, sin PC y sin instalar apps (captura con tu sesión y tu IP). Con Kiwi/Lemur: DevTools de verdad en pantalla. Con captura en vivo: pon la URL y el servidor hace el resto.

### ¿cURL o HAR? ¿Cuál uso?

| | cURL (Copiar como cURL) | HAR (Guardar todo como HAR) |
|---|---|---|
| **Qué es** | Una sola petición, copiada como comando | Un archivo con TODAS las peticiones de la página |
| **Ideal para** | Una llamada concreta que ya identificaste | Explorar con calma todo lo que hace una web |
| **Cómo entra en rae-web** | Pestaña cURL → pegar → Importar | Pestaña HAR → elegir archivo → Cargar HAR |
| **Dato clave** | Trae sus headers y cookies (tokens incluidos) | Igual, pero de todo el flujo de una vez |

Con cualquiera de las dos llegas al mismo sitio: la pantalla **Curar** de rae-web con la lista de llamadas lista para convertir en tu cliente.

---

## Los 4 pasos de rae-web

1. **Capturar** — Consigue el tráfico (cURL, HAR o captura en vivo) e impórtalo. [Guía completa arriba](#cómo-conseguir-el-tráfico-de-una-web-guía-completa).
2. **Curar** — Te aparece la lista de llamadas. Marca cuáles quieres convertir en funciones (toca una para marcar/desmarcar, **doble toque** para ver sus detalles y ponerle un nombre bonito). El botón **Solo API** preselecciona las que parecen de datos.
3. **Generar** — Elige el lenguaje (Python, JavaScript, …) y pulsa **Generar código**. El cliente sale con las credenciales ya incrustadas, listo para ejecutar sin configurar nada (así funciona rae: cero configuración; si las credenciales caducan, recaptura y regenera).
4. **Descargar** — **Copiar** al portapapeles, **Descargar** el archivo o **Descargar ZIP** con todo (cliente + README + OpenAPI + project.json).

La web recuerda tus proyectos en el mismo dispositivo (pantalla **Guardados**) y puedes exportarlos todos como JSON. Funciona en español e inglés (botón 🌐), está pensada para usarse con los pulgares a 375 px, y siendo una PWA puedes instalarla en Android como app ("Añadir a pantalla de inicio").

---

## La captura en vivo y el servidor (qué son y cuándo los necesitas)

**La web sola** (lo que hay en la carpeta `docs/` de este repo) hace los 4 pasos con cURL y HAR. Pero hay una cosa que una página web **no puede hacer por sí sola**: abrir un navegador en un servidor para espiar el tráfico de otra web mientras navega. Eso lo hace el **servidor de captura** (carpeta `server/`).

¿Y qué pinta tiene? Piénsalo así:

```
[tu móvil]                    [tu servidor en la nube]           [la web que quieres]
 rae-web  ──"cap túrame      FastAPI recibe el encargo ──▶ abre la web con un
 (estática)   esta web" ─────▶  y le dice al motor:      │    navegador invisible
                              Obscura (Rust, ligero) ◀────┘    (Obscura o Chromium)
                                    │
                                    ▼
                              anota cada llamada de datos que la web hace
                                    │
                                    ▼
                     te devuelve la lista → la curas y generas tu cliente
```

- **Obscura** es un navegador sin pantalla, escrito en Rust, que pesa ~70 MB (Chromium pesa 3-4 veces más). Habla el mismo "idioma" que Chrome (el Chrome DevTools Protocol), y rae-web lo usa como motor preferido.
- Si Obscura no está disponible, el servidor usa **Chromium/Playwright** automáticamente. No tienes que hacer nada: el motor `auto` prueba primero Obscura y si falla cambia solo. (Ambos caminos fueron probados de verdad contra un sitio real: ver la sección de pruebas.)
- ¿Cuándo lo necesitas? Si en tu móvil no puedes abrir DevTools y no quieres depender de un PC: con el servidor, la pestaña **Capturar** de la web hace todo el trabajo.

**Cómo desplegar ese servidor, paso a paso y sin saber DevOps:** sigue la guía [docs/DEPLOY.md](docs/DEPLOY.md). Está pensada para subirlo gratis a **Render** en ~10 minutos, con explicación de cada pantalla y qué deberías ver al terminar.

---

## Subir el servidor a internet (Render, gratis)

El resumen en 6 líneas (la guía completa con cada clic está en [docs/DEPLOY.md](docs/DEPLOY.md)):

1. Haz fork de este repositorio (botón **Fork** arriba a la derecha en GitHub).
2. Entra en **render.com**, créate una cuenta gratis con tu cuenta de GitHub.
3. Panel → **New +** → **Blueprint** → elige tu fork.
4. Render lee el archivo `render.yaml` del repo y configura todo solo.
5. Espera ~5-10 minutos a que construya (verás los logs en vivo).
6. Al terminar te da una URL tipo `https://rae-web-capture-xxxx.onrender.com`. Esa es la que pones en la pestaña **Capturar** de la web.

> El plan gratuito de Render duerme el servicio tras 15 minutos sin uso y lo despierta con la primera petición (tarda unos segundos). Para uso personal va sobrado.

> **¿El sitio bloquea la IP de Render?** La captura con eruda (arriba) sale por **tu propia IP** — la residencial/móvil de tu conexión, con tu sesión real — que es justo lo que esos sitios quieren ver. Para capturas automáticas recurrentes están las otras opciones de [docs/DEPLOY.md](docs/DEPLOY.md).

---

## Para programadores: pruebas y API

Todo lo que se afirma arriba está verificado automáticamente (136 checks en verde tras la auditoría integral de 2026-12-05, más 4 clientes generados ejecutados de verdad contra una API capturada: Python, JavaScript, C compilado con gcc y Java 21):

```bash
node --test tests/core.test.mjs              # 69 pruebas del core (parsers, generadores, consolidación, ZIP, fixes R3+R4+R5)
cd server && python -m pytest tests/ -q      # 37 pruebas del servidor (API, SSRF IPv6, WS+token, HAR)
python scripts/e2e_ui.py                     # E2E móvil 375 px (16 checks, saca capturas)
python scripts/e2e_server.py                 # E2E con Obscura real (12 checks)
python scripts/e2e_typescript.py            # E2E TypeScript: tsc --strict + bloqueante + lazy BASE_URL + timeout lectura + R3+R4 (18 checks)
```

API del servidor de captura (documentación interactiva en `/docs` cuando lo tienes corriendo):

| Método | Ruta | Qué hace |
|---|---|---|
| `GET` | `/api/health` | Dice "estoy vivo" (`{"ok": true}`) |
| `POST` | `/api/capture/start` | Empieza a capturar una web: `{url, engine, wait_ms, max_calls}` |
| `GET` | `/api/capture/{id}` | Estado y llamadas capturadas de esa sesión |
| `GET` | `/api/capture/{id}/har` | Lo mismo pero como archivo HAR descargable |
| `POST` | `/api/capture/{id}/stop` | Detiene la sesión |
| `DELETE` | `/api/capture/{id}` | Borra la sesión |

Motores disponibles: `auto` (Obscura y si falla Chromium), `obscura`, `playwright`, `mock` (para pruebas sin red).

Detalles técnicos de cómo encajan las piezas: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Seguridad y uso responsable: [SECURITY.md](SECURITY.md).

---

## Créditos y licencias

- **rae-web** (este repositorio): licencia MIT. Hecho por Lenoxlkz con Z.ai como arquitecto.
- [**reverse-api-engineer**](https://github.com/kalil0321/reverse-api-engineer) de kalil0321 (MIT): la idea original — el agente que convierte webs en APIs — y las convenciones de los clientes generados (credenciales incrustadas, una función por endpoint). rae-web reimplementa esas ideas en un core propio, determinista y sin IA.
- [**Obscura**](https://github.com/h4ckf0r0day/obscura) de h4ckf0r0day (Apache-2.0): el navegador headless en Rust que usa nuestro servidor de captura.
- [**eruda-plus**](https://github.com/masgzy/eruda-plus) de masgzy (MIT), basado en [**eruda**](https://github.com/liriliri/eruda) de liriliri (MIT): la consola de desarrollador móvil que hace posible capturar tráfico desde el propio Chrome del teléfono, sin PC ni instalaciones.

Los avisos de atribución completos están en [NOTICE](NOTICE).

---

## English summary

**rae-web** is an open-source web app that turns any website's traffic into a **production-ready API client** in Python, JavaScript, TypeScript, Go, Java, C#, PHP, Ruby, C, PowerShell or OpenAPI 3.0 — no AI agents, no installation, no advanced skills. Every website already has a hidden API behind it; rae-web captures the traffic you can see in DevTools (cURL or HAR) and turns it into a clean client that keeps working even when the site is redesigned, unlike a scraper.

Live app: **https://lenoxlkz.github.io/rae-web/** (UI in Spanish and English). Everything runs in your browser — pasted traffic never leaves your device. On Android, the recommended capture path is the **eruda-plus bookmarklet**: a favorite that opens mobile DevTools on any site (no PC, no installation), so you can export a HAR or copy as cURL straight from your phone with your own session and IP. The optional self-hosted capture server (folder `server/`) adds live capture using Obscura, a Rust headless browser, with automatic Chromium fallback; the step-by-step guide (including a free Render deployment) is in [docs/DEPLOY.md](docs/DEPLOY.md) (in Spanish).

Verified end-to-end: 104 automated checks green, plus 4 generated clients (Python, JS, C, Java) actually executed against a real captured API.
