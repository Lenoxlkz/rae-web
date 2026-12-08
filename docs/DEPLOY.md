# Guía de despliegue, paso a paso y sin dolor

Esta guía existe para que puedas tener el **servidor de captura de rae-web** funcionando en internet **aunque no seas programador**. Está escrita explicando qué hace cada cosa y qué deberías ver en pantalla, no solo comandos.

Antes de empezar, conviene tener claro **qué vas a desplegar**:

- **La web de rae-web** ya está publicada en https://lenoxlkz.github.io/rae-web/ y no necesitas desplegar nada para usarla (también puedes abrir `docs/index.html` de este repo directamente).
- **El servidor de captura** es lo único que se despliega. Es un programa que corre en la nube, abre webs con un navegador invisible (Obscura, o Chromium si aquél no está) y te devuelve las llamadas de datos que esa web hace por dentro. La web de rae-web se conecta a él desde la pestaña **Capturar**.

> **¿Cómo saber si necesitas el servidor?** Si ya puedes conseguir cURL o HAR desde tu navegador (mira la guía del README), no lo necesitas. Lo necesitas si usas Chrome de Android sin PC cerca: con el servidor, capturar es poner una URL y pulsar un botón.

---

## Índice

1. [Opción A · Captura en el propio móvil con eruda (sin servidor, la más fácil)](#opción-a--captura-en-el-propio-móvil-con-eruda-sin-servidor-la-más-fácil)
2. [Opción B · Render (gratis, ~10 minutos)](#opción-b--render-gratis-10-minutos)
3. [Problemas comunes en Render y qué hacer](#problemas-comunes-en-render-y-qué-hacer)
4. [Opción C · Tu propia PC con Docker](#opción-c--tu-propia-pc-con-docker)
5. [Opción D · Cualquier VPS (servidor virtual)](#opción-d--cualquier-vps-servidor-virtual)
6. [Opción E · Sin Docker, solo Python](#opción-e--sin-docker-solo-python)
7. [Conectar la web con tu servidor](#conectar-la-web-con-tu-servidor)
8. [Variables que puedes ajustar](#variables-que-puedes-ajustar)
9. [Cuánto cuesta / límites del plan gratis](#cuánto-cuesta--límites-del-plan-gratis)

---

## Opción A · Captura en el propio móvil con eruda (sin servidor, la más fácil)

**¿Qué es?** Una forma de capturar las peticiones de cualquier sitio web **desde tu propio celular, sin PC, sin instalar nada y sin desplegar ningún servidor**. Usamos **[eruda-plus](https://github.com/masgzy/eruda-plus)** (basado en [eruda](https://github.com/liriliri/eruda)), una consola de desarrollador para la web móvil que se abre con un marcador (bookmarklet).

**Por qué va primero:** es la vía con menos pasos y menos piezas que pueden fallar — no hay cuenta que crear, ni servidor que desplegar, ni despertares de servicios dormidos. Instalas el marcador una vez (un minuto) y capturas en cualquier web, siempre. Y como es tu propio Chrome el que navega, **las peticiones salen con tus cookies y tu IP** — la misma que la web espera de ti.

**Cuándo no te basta:** si necesitas que **rae-web capture solo** (sin que tú navegues) o capturas automáticas y recurrentes, esa es la pestaña **Capturar** con el servidor (opciones B-E). Para conseguir el tráfico una vez y generar tu cliente, eruda es todo lo que necesitas.

### Paso 1 · Crear el marcador (solo una vez)

Este paso se hace **una sola vez**. Después, el marcador sirve para cualquier sitio web.

1. Copia este código completo:

   ```
   javascript:(function(){var s=document.createElement('script');s.src='https://cdn.jsdelivr.net/gh/masgzy/eruda-plus@main/dist/eruda.js';s.onload=function(){eruda.init();};document.body.appendChild(s);})();
   ```

2. En Chrome, entra a cualquier página y guárdala en **favoritos** (⋮ → estrella).
3. Ve a **Favoritos**, edita el que acabas de guardar:
   - **Nombre:** `eruda`
   - **URL:** borra todo y pega el código.
4. Guarda.

### Paso 2 · Capturar las peticiones

1. Entra al sitio web que quieres usar.
2. Toca la barra de direcciones y escribe `eruda`.
3. Elige la opción con el **icono de estrella** (tu favorito), **no** la búsqueda de Google.
4. Aparece el panel de DevTools (botón flotante con engranaje).
5. Abre la pestaña **Network**.
6. Navega un poco por el sitio: entra a un manga, a un capítulo, haz una búsqueda… lo que quieras que haga tu API.
7. Verás las solicitudes aparecer en la lista de **Network**.

### Paso 3 · Exportar el HAR

1. En el panel Network, toca el filtro **Fetch/XHR** (así quedan solo las peticiones de la API).
2. Toca el **botón de descarga** para exportar el archivo **HAR**.
3. ¡Listo! Ya tienes tu archivo `.har`.

> Alternativa: toca una petición específica y usa **Copy as cURL** para pegarla directamente en la pestaña cURL de rae-web.

### Paso 4 · Usarlo en rae-web

Sube el archivo HAR (o pega el cURL) en https://lenoxlkz.github.io/rae-web/ → pestaña **HAR** (o **cURL**) → genera tu cliente de API, listo para conectar con el plugin y la app consumidora. Todo se procesa dentro de tu propio navegador; tus tokens y cookies no salen de tu dispositivo.

### Si algo falla

| Problema | Solución |
| --- | --- |
| No aparece el panel | Ese sitio bloquea scripts externos (CSP). Prueba con un navegador que tenga DevTools, como Lemur. |
| Faltan peticiones | eruda solo ve lo que pasa **después** de abrirlo. Si recargas la página, se cierra: vuelve a tocar el favorito y repite la acción. |
| Faltan cookies de sesión | Las cookies HttpOnly no son visibles desde un script. Es una limitación del método. |
| Toqué el favorito y no pasó nada | Seguramente tocaste la búsqueda de Google. Elige la sugerencia con la estrella. |

> **Si un sitio desconfía de tu IP**, el navegador de esta opción es el tuyo: la captura sale por tu IP residencial/móvil con tu sesión real, que es justo lo que el sitio espera ver.

---

## Opción B · Render (gratis, ~10 minutos)

**¿Qué es Render?** Un servicio de nube donde subes un programa y te dan una dirección de internet para usarlo. Tiene un plan gratuito perfecto para uso personal: el servidor "duerme" si nadie lo usa 15 minutos y despierta solo cuando lo llamas (tarda unos segundos en despertar).

### Lo que necesitas antes de empezar

1. **Una cuenta de GitHub** (gratis). Si estás leyendo esto en el repo, ya la tienes.
2. **Una cuenta de Render** (gratis): se crea en 30 segundos con tu cuenta de GitHub.
3. **Nada más.** No hay que instalar programas, ni escribir comandos, ni saber Linux.

### Los pasos, uno a uno

**Paso 1 · Haz un fork del repositorio.**

Un "fork" es tu copia personal del proyecto en tu cuenta de GitHub. Render va a desplegar **tu copia**, no la original, para que tengas control total.

- Entra a `https://github.com/Lenoxlkz/rae-web` (o al repo que estés viendo).
- Arriba a la derecha pulsa el botón **Fork** → **Create fork**.
- Al terminar tendrás `https://github.com/TU-USUARIO/rae-web`. Déjala abierta en una pestaña.

**Paso 2 · Crea tu cuenta en Render.**

- Entra a **https://render.com** y pulsa **Get Started** (o **Sign Up**).
- Elige **Sign up with GitHub** y autoriza. Así Render podrá ver tu fork sin contraseñas raras.
- Al entrar verás un panel (dashboard) casi vacío. Eso es todo.

**Paso 3 · Crea el servicio desde el Blueprint.**

El repositorio trae un archivo mágico llamado `render.yaml` (el "blueprint") que le dice a Render exactamente cómo montar el servidor: qué Dockerfile usar, cómo comprobar que está vivo, y qué ajustes aplicar. Gracias a ese archivo **no tienes que configurar nada a mano**.

- En el panel de Render pulsa **New +** (arriba a la derecha) → **Blueprint**.
- Render te pedirá permiso para acceder a tus repositorios de GitHub: dale acceso (puedes elegir "all repositories" o solo este).
- Te mostrará una lista de tus repos. Selecciona **tu fork de rae-web**.
- Render leerá el blueprint y te mostrará algo como *"1 service will be created: rae-web-capture"*. Acepta y pulsa **Apply** (o **Create**).

**Paso 4 · Espera la construcción (5-10 minutos).**

- Verás la página de tu servicio con un estado **"Building / In progress"** y abajo un registro (log) que va escribiendo líneas.
- Es normal verlo descargar muchas cosas: está instalando Obscura (el navegador ligero), Chromium (el respaldo) y las librerías de Python. Solo pasa la primera vez.
- **Señal de que todo va bien:** en el log aparecen líneas como `Successfully installed ...` y al final algo como `[rae-web] arrancando la API en el puerto ...` seguido de `Uvicorn running on ...`.
- El estado cambia a **Live** (verde) cuando está listo. Si se pone rojo, mira la sección de problemas comunes.

**Paso 5 · Comprueba que funciona (30 segundos).**

- En la parte superior de la página de tu servicio está la **URL** pública, algo como `https://rae-web-capture-ab1c.onrender.com`. Cópiala.
- Ábrela en el navegador añadiendo `/api/health` al final, por ejemplo: `https://rae-web-capture-ab1c.onrender.com/api/health`.
- **Si ves `{"ok":true}`** → tu servidor está vivo y funcionando en internet. 🎉

**Paso 6 · Úsalo desde la web de rae-web.**

- Abre https://lenoxlkz.github.io/rae-web/ → pestaña **Capturar**.
- En *"URL del servidor de captura"* pega tu URL de Render (sin el `/api/health`, solo la base: `https://rae-web-capture-ab1c.onrender.com`).
- Abajo, en *"Web a capturar"*, pon la web que te interesa.
- Pulsa **Iniciar captura**, espera unos segundos, pulsa **Actualizar** y verás las llamadas aparecer. Cuando termine, el botón de la lista te las lleva directo a la pantalla **Curar**.

### Cómo debería terminar todo

Si todo salió bien, tienes:

| Qué | Dónde | Cómo se ve |
|---|---|---|
| Tu fork del repo | `github.com/TU-USUARIO/rae-web` | Igual que el original |
| Tu servidor | `https://rae-web-capture-xxxx.onrender.com` | `/api/health` responde `{"ok":true}` |
| La web | `https://lenoxlkz.github.io/rae-web/` (o tu propio GitHub Pages) | Pestaña Capturar con tu URL puesta |
| Uso real | Móvil o PC | Pones una web → Iniciar captura → Curar → Generar |

Y lo más importante: **capturar una web ya no requiere DevTools ni PC** — pones la dirección y el servidor hace el resto.

> **Actualizar en el futuro:** si el proyecto original mejora, en tu fork pulsa **Sync fork** en GitHub, y Render volverá a construir automáticamente. Nada más.

> **Caché de la web (importante si sincronizas cambios de la web):** la web es una PWA con *service worker* (`docs/sw.js`) que guarda los archivos en una caché local para funcionar offline. Esa caché se llama `rae-web-vNN` y el SW solo la renueva cuando el **número de versión sube**. Si un cambio toca un archivo de la lista `ASSETS` de `sw.js` (por ejemplo `js/core/codegen.js`, el generador), la persona que hace el commit **debe elevar `rae-web-vNN` en el mismo commit**. Sin ese cambio de número, los navegadores que ya visitaron la web se quedan con la versión vieja de la caché aunque el servidor ya sirva la nueva: en la práctica, "no funciona pero el deploy está al día". Pasó entre la revisión 6 y la 10 de este repo (cambios en `codegen.js` sin bump de caché) y es la primera cosa que hay que revisar cuando alguien reporte que la web no refleja los últimos cambios.

---

## Problemas comunes en Render y qué hacer

**El build falla con "error while loading shared libraries: libatomic.so.1" (exit code 127).**
Este error apareció el 4 de diciembre de 2026 y **ya está corregido en el repositorio**: la imagen base que usa el Dockerfile cambió de Debian 12 a Debian 13 por debajo (sin que nadie tocara nada), y la nueva ya no trae una librería (`libatomic.so.1`) que el instalador de Playwright necesita. Si tu fork se quedó con la versión vieja del Dockerfile, sincronízalo (**Sync fork** en GitHub) y vuelve a desplegar (**Manual Deploy → Deploy latest commit**). No perdiste nada: en tu intento fallido, la descarga de Obscura y las dependencias de Python sí funcionaron; solo fallaba ese paso.

**El build falla con "out of memory" o se queda eterno en "Building".**
El plan gratis tiene 512 MB de RAM y a veces la instalación de Chromium se atraganta. Entra a la página de tu servicio → **Settings** → pulsa **Manual Deploy** → **Clear build cache & deploy** y prueba otra vez. Suele bastar.

**El estado está "Live" pero `/api/health` no carga.**
Dos causas típicas: (1) estás poniendo la URL mal — copia la exacta de la página del servicio; (2) el servicio estaba dormido: el plan gratis lo duerme tras 15 min sin uso; la **primera** petición tarda ~30-60 s en despertarlo, inténtalo de nuevo y espera.

**Funcionó pero de repente da 502/503.**
Es la siesta del plan gratis. Despierta con cualquier petición (abre `/api/health` y espera). Si necesitas que nunca duerma, el plan de pago (~$7/mes) lo mantiene siempre activo.

**"URLs de red privada no permitidas" al capturar algo.**
No es un error: es la protección anti-abuso funcionando. El servidor rechaza capturar direcciones internas (localhost, IPs de red casera, etc.). Captura webs públicas de internet y todo irá bien.

**Quiero capturar una web que está en mi propia red/localhost.**
Solo para desarrollo: en Render entra a tu servicio → **Environment** → añade la variable `RAE_ALLOW_PRIVATE` = `1` → **Save** (se reconstruye en un momento). Úsalo con cabeza: es un agujero de seguridad si tu servidor es público.

**Captura una web pero no aparecen llamadas.**
Algunas webs cargan sus datos tarde o por WebSockets (chats, cotizaciones en vivo). Sube el tiempo de espera: en la pestaña Capturar de la web no hay control todavía, pero puedes llamar a la API directamente con `wait_ms` mayor (ej. 8000). Las webs que dependen 100% de WebSockets quedan fuera del alcance por ahora. Si solo necesitas el tráfico una vez, la [Opción A (eruda)](#opción-a--captura-en-el-propio-móvil-con-eruda-sin-servidor-la-más-fácil) no tiene ese problema: lo que ves en Network es lo que hay.

**Quiero borrar todo.**
En Render: tu servicio → **Settings** → abajo del todo **Delete**. En GitHub: tu fork → Settings → Delete repository. No queda nada atrás.

---

## Opción C · Tu propia PC con Docker

**Necesitas:** una PC con [Docker Desktop](https://www.docker.com/products/docker-desktop/) instalado (Windows/Mac/Linux) y la PC encendida mientras lo uses. Ventaja: gratis e ilimitado; desventaja: solo sirve mientras tu PC esté encendida y en la misma red.

```bash
# 1. Descarga el proyecto (o usa tu fork)
git clone https://github.com/Lenoxlkz/rae-web.git
cd rae-web/server

# 2. Construye y arranca (la primera vez tarda ~5 min: baja Obscura y Chromium)
docker compose up -d

# 3. Comprueba que está vivo
curl http://localhost:8000/api/health
# → {"ok":true}

# Para ver qué hace:   docker compose logs -f
# Para detenerlo:      docker compose down
```

Desde tu teléfono, y estando en la misma red Wi-Fi que la PC, usa `http://IP-DE-TU-PC:8000` (averigua la IP con `ipconfig` en Windows o `ifconfig`/`ip a` en Mac/Linux; por ejemplo `http://192.168.1.50:8000`).

## Opción D · Cualquier VPS (servidor virtual)

**Necesitas:** un servidor Linux alquilado (DigitalOcean, Hetzner, Vultr… desde ~$4/mes) con Docker instalado y acceso por SSH.

```bash
# dentro del VPS, por SSH:
git clone https://github.com/Lenoxlkz/rae-web.git
cd rae-web/server
docker compose up -d          # arranca en el puerto 8000
```

Apunta tu dominio o simplemente usa `http://IP-DEL-VPS:8000`. Para HTTPS, ponle delante un proxy como Caddy (dos líneas de configuración) o usa Cloudflare Tunnel. Es la opción más estable (nunca se duerme), pero cuesta dinero y requiere mantener el VPS.

## Opción E · Sin Docker, solo Python

**Necesitas:** Python 3.11 o superior instalado. Es la vía para desarrolladores o para probar en tu máquina sin instalar Docker:

```bash
cd server
pip install -r requirements.txt
python -m playwright install chromium --with-deps   # motor de respaldo

# (opcional, recomendado) instala Obscura, el motor ligero:
#   descarga obscura-x86_64-linux.tar.gz (o tu arquitectura) de
#   https://github.com/h4ckf0r0day/obscura/releases
#   descomprímelo y pon el binario en tu PATH

sh docker/start.sh        # arranca Obscura si existe + la API en el puerto 8000
```

O más directo, saltándote el script: `uvicorn app.main:app --host 0.0.0.0 --port 8000` (con `RAE_OBSCURA_WS` apuntando a tu Obscura si lo levantaste aparte).

> **¿Quieres el navegador interactivo de verdad?** El interactivo necesita Chrome; Chrome necesita un PC, Docker o VPS (opciones C-E). En servidores Linux (Docker/VPS) puedes además probar el **modo headed**: la variable `RAE_INTERACTIVE_HEADED=1` abre Chrome con pantalla virtual Xvfb — Cloudflare Turnstile a veces entra en un bucle de recargas cuando detecta señales de headless, y con Xvfb el Chrome es de ventana de verdad. Consume algo más de memoria: en el plan free de Render (512 MB) conviene dejarlo apagado; en Docker/VPS con 1 GB+ va bien. La imagen Docker ya trae Xvfb instalado.

---

## Conectar la web con tu servidor

Sea cual sea la opción que elegiste, el último paso es el mismo:

1. Abre la web de rae-web (la publicada o tu copia).
2. Pestaña **Capturar** → en *URL del servidor de captura* escribe la dirección de TU servidor:
   - Render: `https://rae-web-capture-xxxx.onrender.com`
   - PC local: `http://192.168.1.XX:8000` (desde el móvil, misma Wi-Fi)
   - VPS: `http://tu-ip:8000` o tu dominio
3. Pon la web a capturar → **Iniciar captura** → espera → **Actualizar**.
4. Cuando el estado dice *Terminada*, las llamadas entran solas a la pantalla **Curar** y sigues el flujo normal de siempre.

> Nota: los navegadores solo permiten conexiones `http://` (sin la "s") desde la propia red local. Si tu web la sirves por HTTPS, el servidor también debe ser HTTPS (Render ya lo trae; en VPS añádeselo con Caddy/Cloudflare).

---

## Variables que puedes ajustar

Todas son opcionales; los valores por defecto sirven para el 99% de los casos. En Render se cambian en **Environment** del servicio; en Docker, editando la sección `environment` del `docker-compose.yml`.

| Variable | Por defecto | Qué controla |
|---|---|---|
| `RAE_ALLOW_PRIVATE` | `0` | `1` = permitir capturar direcciones internas (solo para pruebas; peligroso en público) |
| `RAE_CAPTURE_TIMEOUT_S` | `120` | Segundos máximos que vive una captura antes de cerrarse sola |
| `RAE_MAX_SESSIONS` | `20` | Cuántas capturas simultáneas admite (límite anti-saturación) |
| `RAE_MAX_RESPONSE_BODY` | `65536` | Tamaño máximo que guarda de cada respuesta (en bytes) |
| `RAE_OBSCURA_WS` | (auto) | Dónde está el motor Obscura; el script de arranque lo configura solo |
| `RAE_INTERACTIVE_HEADED` | `0` | `1` = Chrome interactivo con pantalla virtual Xvfb (anti-bucle de Turnstile; pide más RAM; Docker/VPS ya traen Xvfb) |

## Cuánto cuesta / límites del plan gratis

| | eruda (Opción A) | Render free | Docker en tu PC | VPS |
|---|---|---|---|---|
| Precio | $0 | $0 | $0 | ~$4-6/mes |
| Duerme tras 15 min sin uso | — (no hay servidor) | Sí (despierta en ~1 min) | No | No |
| IP de salida | La tuya (residencial/móvil) | Datacenter (algunos sitios la castigan) | La de tu casa | Datacenter |
| Interactivo (navegador embebido) | — (no aplica: navegas tú) | Sí | Sí | Sí |
| Requisitos | Chrome/Edge del móvil | Cuenta de GitHub + Render | Docker en la PC | Servidor alquilado |
| Ideal para | Conseguir el tráfico una vez, sin instalar nada | Capturas automáticas sin PC | Uso en casa | Uso serio/compartido |

---

*¿Algo no funcionó como se describe? Abre un issue en el repositorio describiendo qué paso y qué viste: esta guía se mejora con casos reales.*
