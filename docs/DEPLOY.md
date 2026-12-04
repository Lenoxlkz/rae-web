# Guía de despliegue, paso a paso y sin dolor

Esta guía existe para que puedas tener el **servidor de captura de rae-web** funcionando en internet **aunque no seas programador**. Está escrita explicando qué hace cada cosa y qué deberías ver en pantalla, no solo comandos.

Antes de empezar, conviene tener claro **qué vas a desplegar**:

- **La web de rae-web** ya está publicada en https://lenoxlkz.github.io/rae-web/ y no necesitas desplegar nada para usarla (también puedes abrir `docs/index.html` de este repo directamente).
- **El servidor de captura** es lo único que se despliega. Es un programa que corre en la nube, abre webs con un navegador invisible (Obscura, o Chromium si aquél no está) y te devuelve las llamadas de datos que esa web hace por dentro. La web de rae-web se conecta a él desde la pestaña **Capturar**.

> **¿Cómo saber si necesitas el servidor?** Si ya puedes conseguir cURL o HAR desde tu navegador (mira la guía del README), no lo necesitas. Lo necesitas si usas Chrome de Android sin PC cerca: con el servidor, capturar es poner una URL y pulsar un botón.

---

## Índice

1. [Opción A · Render (gratis, recomendada, ~10 minutos)](#opción-a--render-gratis-recomendada-10-minutos)
2. [Problemas comunes en Render y qué hacer](#problemas-comunes-en-render-y-qué-hacer)
3. [Opción B · Tu propia PC con Docker](#opción-b--tu-propia-pc-con-docker)
4. [Opción C · Cualquier VPS (servidor virtual)](#opción-c--cualquier-vps-servidor-virtual)
5. [Opción D · Sin Docker, solo Python](#opción-d--sin-docker-solo-python)
6. [Conectar la web con tu servidor](#conectar-la-web-con-tu-servidor)
7. [Variables que puedes ajustar](#variables-que-puedes-ajustar)
8. [Cuánto cuesta / límites del plan gratis](#cuánto-cuesta--límites-del-plan-gratis)

---

## Opción A · Render (gratis, recomendada, ~10 minutos)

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
Algunas webs cargan sus datos tarde o por WebSockets (chats, cotizaciones en vivo). Sube el tiempo de espera: en la pestaña Capturar de la web no hay control todavía, pero puedes llamar a la API directamente con `wait_ms` mayor (ej. 8000). Las webs que dependen 100% de WebSockets quedan fuera del alcance por ahora.

**Quiero borrar todo.**
En Render: tu servicio → **Settings** → abajo del todo **Delete**. En GitHub: tu fork → Settings → Delete repository. No queda nada atrás.

---

## Opción B · Tu propia PC con Docker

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

## Opción C · Cualquier VPS (servidor virtual)

**Necesitas:** un servidor Linux alquilado (DigitalOcean, Hetzner, Vultr… desde ~$4/mes) con Docker instalado y acceso por SSH.

```bash
# dentro del VPS, por SSH:
git clone https://github.com/Lenoxlkz/rae-web.git
cd rae-web/server
docker compose up -d          # arranca en el puerto 8000
```

Apunta tu dominio o simplemente usa `http://IP-DEL-VPS:8000`. Para HTTPS, ponle delante un proxy como Caddy (dos líneas de configuración) o usa Cloudflare Tunnel. Es la opción más estable (nunca se duerme), pero cuesta dinero y requiere mantener el VPS.

## Opción D · Sin Docker, solo Python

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

## Cuánto cuesta / límites del plan gratis

| | Render free | Docker en tu PC | VPS |
|---|---|---|---|
| Precio | $0 | $0 | ~$4-6/mes |
| Duerme tras 15 min sin uso | Sí (despierta en ~1 min) | No | No |
| Horas de uso | 750 h/mes | Ilimitado | Ilimitado |
| RAM | 512 MB | La de tu PC | La que contrates |
| Ideal para | Probar y uso personal | Uso en casa | Uso serio/compartido |

---

*¿Algo no funcionó como se describe? Abre un issue en el repositorio describiendo qué paso y qué viste: esta guía se mejora con casos reales.*
