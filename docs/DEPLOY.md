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
6. [Opción E · Tu propio móvil con PocketHost (IP residencial)](#opción-e--tu-propio-móvil-con-pockethost-ip-residencial)
7. [Conectar la web con tu servidor](#conectar-la-web-con-tu-servidor)
8. [Variables que puedes ajustar](#variables-que-puedes-ajustar)
9. [Cuánto cuesta / límites del plan gratis](#cuánto-cuesta--límites-del-plan-gratis)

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

## Opción E · Tu propio móvil con PocketHost (IP residencial)

**Necesitas:** un móvil Android 10 (o superior) de 64 bits, y la app [PocketHost](https://github.com/Kehn-Marv/pockethost) instalada. Nada más: este servidor para PocketHost es 100% biblioteca estándar de Python, no instala ni compila nada.

**Qué problema resuelve:** Render (y cualquier nube) sale a internet con una IP de datacenter, y algunos sitios las tratan con desconfianza: desafíos que se recargan solos, baneos temporales, muros. Tu móvil sale por la IP de tu operador (residencial/móvil), que es justo el tipo de IP que esos sitios consideran "gente normal". Las capturas que hace el servidor en tu móvil salen por tu IP.

**La parte honesta — qué puede y qué no puede hacer en el móvil** (Android sin root no permite Docker ni ejecutar binarios, y PocketHost solo corre Python puro):

| Función | En PocketHost |
|---|---|
| Modo rápido con motor `http` (sin navegador: descarga la página y sus recursos con cabeceras reales de Chrome) | ✅ Sí — y sale por la IP de tu móvil |
| Interfaz web completa (Curar, generar código, proyectos) | ✅ Sí (la sirve el propio servidor) |
| Modo interactivo (navegador embebido, pasar desafíos a mano) | ❌ No — Chrome no puede ejecutarse en Android sin root |
| Ejecutar JavaScript del sitio | ❌ No — para muros con desafío activo, inyecta cookies (abajo) |
| WebSocket de la vista embebida | ❌ No (solo lo usa el interactivo) |

### Los pasos, uno a uno

1. **Instala PocketHost en el móvil.** Entra a https://github.com/Kehn-Marv/pockethost → **Releases** y descarga el APK firmado (Android pedirá autorizar "instalar apps de fuentes desconocidas" la primera vez; es normal). PocketHost está en versión 0.1.0: funciona, pero es joven.
2. **Trae este proyecto al móvil.** PocketHost importa proyectos desde ZIP, carpeta o repositorio Git (GitHub, GitLab, Gitea, Forgejo, Bitbucket). Lo más simple:
   - En GitHub, este repo → botón verde **Code** → **Download ZIP**.
   - PocketHost → **Projects** → **New** → importa ese ZIP.
3. **Abre el proyecto.** PocketHost lee el `pockethost.yaml` que está en la raíz del repo (puerto 8100, health en `/api/health`, volumen `data` para las cookies). No pedirá instalar paquetes: no tiene ninguno.
4. **Deploy → Start.** La primera vez Android te pedirá activar el **Modo hosting** (la app corre en segundo plano con una notificación permanente): acéptalo, y si te ofrece excluir la app de la optimización de batería, acéptalo también (si no, Android la dormirá y el servidor se caerá).
5. **Comprueba que está vivo.** El proyecto muestra **Running** y su URL local (`http://127.0.0.1:8100/`). Si abres esa URL en el navegador del propio móvil verás la web de rae-web servida desde tu teléfono.
6. **Conecta la web al servidor** (sigue en "Conectar la web con tu servidor", abajo):
   - Si usas la web **en el mismo móvil**: URL del servidor = `http://127.0.0.1:8100`.
   - Si usas la web desde otro dispositivo de tu Wi-Fi: PocketHost → **Sharing** → **Local network** → te da una URL HTTPS con token de acceso; esa es la que pones en la web.
   - Para alcanzarlo desde internet (fuera de casa), PocketHost ofrece URLs públicas a través de un **relay** autoalojado en un servidor pequeño con IP pública (guía en `docs/RELAY.md` del proyecto PocketHost).
7. **Captura como siempre:** pestaña **Capturar** → URL del sitio → **Iniciar captura**. Las llamadas entran a **Curar** y sigues el flujo normal.

### Sitios con Cloudflare: inyecta las cookies (cf_clearance)

Sin JavaScript, un desafío de Cloudflare no se puede pasar solo. El truco: pásalo una vez en el navegador de tu móvil y regálasela al servidor.

1. En el Chrome del móvil, entra al sitio y pasa el desafío como siempre (check "no soy un robot" o el muro completo).
2. Exporta las cookies del sitio con una extensión tipo *Get cookies.txt* / *Cookie editor*.
3. Inyéctalas al servidor (este ejemplo es para la URL local; desde PC usa la URL del gateway/relay):
   ```bash
   curl -X POST http://127.0.0.1:8100/api/cookies \
     -H "Content-Type: application/json" \
     -d '{"domain":"zonatmo.net","user_agent":"<el User-Agent de tu Chrome móvil>","cookies":[{"name":"cf_clearance","value":"PÉGALA-AQUÍ","path":"/"}]}'
   ```
   - **El `user_agent` importa:** Cloudflare ata `cf_clearance` al User-Agent con el que se pasó el desafío. Si tu servidor usara su UA por defecto (Chrome de escritorio) y la cookie salió de tu Chrome móvil, el sitio la rechazaría. Con `user_agent` le dices al motor qué UA usar para ese dominio.
4. A partir de aquí, las capturas de ese dominio llevan las cookies automáticamente. Se guardan en el volumen `data` y **sobreviven a reinicios y despliegues**.
   - Ver dominios guardados: `GET /api/cookies` · Borrar un dominio: `DELETE /api/cookies/<dominio>`.
   - `cf_clearance` caduca (normalmente en días/semanas): si el muro vuelve, repite del paso 1 al 3.

> Recordatorio útil: si el sitio bloquea a Render por su IP de datacenter, este servidor en tu móvil es la vía limpia — y puedes tener ambos: Render para cuando sí responde, PocketHost para cuando se pone quisquilloso con la IP.

### Problemas de PocketHost y su solución

#### El despliegue se queda en "Reintentando..." con `CANNOT LINK EXECUTABLE ... libpocketpython.so: can't enable GNU RELRO protection ... Out of memory`

Este error **no es culpa de tu proyecto** y **no lo causa la memoria que pusiste en el manifiesto** (ni `memoryMb: 256` ni otro valor lo arregla ni lo empeora). Lo que falla es el *lanzador nativo* de PocketHost (el ejecutable que arranca Python), y falla **antes de ejecutar una sola línea de tu código**: el enlazador de Android no logra aplicar la protección RELRO a su binario y aborta el arranque.

El "Out of memory" del mensaje es **engañoso** (el mismo texto aparece documentado en otros proyectos nativos de Android, p. ej. ffmpeg-kit y Termux, donde resultó no ser falta de RAM). Las causas reales conocidas, en orden de probabilidad:

1. **El proceso se apagó solo antes del crash (tu caso).** Eso apunta al *memory killer* de Android: "la primera vez arrancó bien, luego se apagó y se detuvo" es el síntoma clásico de Android matando el proceso del workload por presión de memoria del sistema, no de un error del proyecto. Cuando PocketHost intenta relanzarlo, el teléfono sigue ahogado y el enlazador ya no encuentra memoria libre ni para arrancar el lanzador (que apenas pesa unos KB), y de ahí el `Out of memory` del RELRO. Los reintentos cada vez más espaciados (1.8 s → 2.3 s → 7 s → ...) son la estrategia normal de *back-off*; no es que "se trabe", es que está esperando más entre intento e intento porque los anteriores fallaron.
2. **Falta de RAM libre real** (móvil con poca memoria o muchas apps en segundo plano). Cierra apps, reinicia el móvil y reintenta.
3. **Kernel de 16 KB de tamaño de página** (móviles con Android 15+ y kernel moderno). El lanzador de PocketHost 0.1.0 ya está compilado con alineación de 16 KB, así que esto es menos probable, pero si tu móvil es de esos y nada más funciona, es la causa a investigar (en ffmpeg-kit ese mismo error era exactamente esto: un segmento RELRO desalineado, no RAM).
4. **Bug del propio PocketHost 0.1.0 en arm64 físico.** Su documentación de pruebas (TESTING.md) solo registra pruebas en **emulador x86_64**; tu teléfono físico arm64 es territorio menos probado. Con 3 días de vida y cero issues en GitHub, puede que seas el primero en reportarlo.

**Qué hacer, en orden:**

1. **Reinicia el móvil** (libera la memoria que el linker no encontraba; el RELRO de arranque casi siempre vuelve a funcionar) y arranca el proyecto de nuevo. Si vuelve a morir al rato, ve al punto 3.
2. **Reduce la presión de memoria:** cierra apps pesadas, quita el proyecto de la pantalla de "recientes" (o congélalo si tu ROM lo permite) y verifica que PocketHost está exenta de optimización de batería (Android → Ajustes → Batería → Sin restricciones para PocketHost).
3. **Reporta el fallo a PocketHost:** en GitHub → **Issues** → **New issue**, pega los logs completos (los que empiezan `CANNOT LINK EXECUTABLE ... RELRO ... Out of memory`) y añade tu modelo de móvil, versión de Android y si el kernel es de 16 KB (`adb shell getconf PAGESIZE` → `16384` lo confirma). Es un fallo del lanzador de la app, no de tu proyecto; con tu reporte pueden corregirlo (y probablemente ya hay un APK más nuevo: mira **Releases**).
4. **Mientras tanto, plan B en el mismo móvil: Termux.** Todo este proyecto también corre en [Termux](https://termux.dev) (Python puro, sin root):
   ```bash
   pkg install python git
   git clone https://github.com/TU-USUARIO/rae-web.git && cd rae-web
   PORT=8100 python main.py
   ```
   Misma ventaja de IP residencial, mismo `main.py`, mismas cookies de Cloudflare en `data/`. Diferencias: no hay health check automático ni reinicio (si Android mata el proceso, lo relanzas tú), y hay que darle a Termux el permiso *Wakelock* (botón *Acquire wakelock* en la notificación) para que Android no lo duerma. Para que sobreviva al cierre de la app, ejecútalo dentro de `tmux` (`pkg install tmux`) o con `termux-wake-lock` activado.

#### La URL "Este dispositivo" (`http://127.0.0.1:8100`) no funciona

- Si el proyecto está **detenido o reintentando** (el caso del error RELRO de arriba): no hay nada escuchando en el 8100. Arranca el proyecto primero.
- Si el proyecto está **Running** y aun así no abre: la URL solo funciona **en el navegador del propio móvil** (127.0.0.1 = "este dispositivo"). Desde otro dispositivo usa la URL de **Sharing → Local network**.
- El propio PocketHost avisa: *todos* los workloads son alcanzables por otras apps del teléfono en los puertos loopback. Eso incluye a otras apps, no solo a tu navegador: cualquier app del móvil podría hablar con el servidor. Por eso este proyecto escucha en loopback y el gateway con token es la única puerta a la LAN.

#### La URL "Local Network" (`https://192.168.x.x:9443`) no funciona

Tres cosas distintas se mezclan aquí; compruébalas en este orden:

1. **Falta el token (lo más común).** El gateway de LAN de PocketHost **exige un token de acceso en cada petición HTTP**: sin él responde `401`, y la web no puede hablar con el servidor. PocketHost lo muestra en **Sharing → Local network**. Desde la versión de la web que publica este repo, pégalo junto a la URL en *URL del servidor de captura*, separado por `#`:
   ```
   https://192.168.40.189:9443#EL-TOKEN-QUE-TE-DIO-POCKETHOST
   ```
   La web lo manda automáticamente como cabecera `X-PocketHost-Token` en cada llamada (health, start, poll). El token se queda en tu navegador (`localStorage`) y solo viaja hacia tu móvil.
   - Comprobación rápida desde una terminal del PC: `curl -k -H "X-PocketHost-Token: EL-TOKEN" https://192.168.40.189:9443/api/health` → debe devolver `{"ok":true,...}`.
2. **Certificado autofirmado.** El gateway usa un certificado firmado por el propio móvil, así que el navegador muestra un aviso la primera vez. Acepta el riesgo (es tu móvil) comparando la huella que muestra el navegador con la que PocketHost enseña en **Sharing** si quieres estar seguro. Nota: la web publicada (HTTPS) no puede llamar a un `https://` con cert autofirmado sin aceptarlo antes — si te bloquea, abre la URL del gateway una vez en otra pestaña, acepta el aviso, y vuelve.
3. **Proyecto parado.** Si el workload no está en estado RUNNING, el gateway responde `503 Service Unavailable` aunque el token sea correcto. Arranca el proyecto primero.
4. **Móvil y PC en la misma red.** La IP `192.168.40.189` solo es alcanzable desde la misma Wi-Fi (o VPN) del móvil. Si estás en otra red o con datos móviles, usa el relay público o espera a llegar a casa.

> El modo interactivo (navegador embebido) **no funciona vía gateway LAN** en PocketHost 0.1.0: el gateway exige el token por cabecera, y los WebSockets del navegador no pueden mandar cabeceras. Usa el modo **Rápido**, o abre la web directamente en `http://127.0.0.1:8100` en el propio móvil (ahí todo funciona, sin gateway).

### ¿Y si quiero el navegador interactivo de verdad?

El interactivo necesita Chrome; Chrome necesita un PC, Docker o VPS (opciones A-D). En servidores Linux (Docker/VPS) puedes además probar el **modo headed**: la variable `RAE_INTERACTIVE_HEADED=1` abre Chrome con pantalla virtual Xvfb — Cloudflare Turnstile a veces entra en un bucle de recargas cuando detecta señales de headless, y con Xvfb el Chrome es de ventana de verdad. Consume algo más de memoria: en el plan free de Render (512 MB) conviene dejarlo apagado; en Docker/VPS con 1 GB+ va bien. La imagen Docker ya trae Xvfb instalado.

---

## Conectar la web con tu servidor

Sea cual sea la opción que elegiste, el último paso es el mismo:

1. Abre la web de rae-web (la publicada o tu copia).
2. Pestaña **Capturar** → en *URL del servidor de captura* escribe la dirección de TU servidor:
   - Render: `https://rae-web-capture-xxxx.onrender.com`
   - PocketHost (misma web y servidor en tu móvil): `http://127.0.0.1:8100`
   - PocketHost compartido en Wi-Fi: la URL HTTPS con token que te da **Sharing** → **Local network**, pegada como `https://192.168.40.189:9443#EL-TOKEN` (el token va tras una `#`; la web lo manda sola en cada petición)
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

En el servidor de PocketHost (opción E) las variables son otras y van en el `main.py` de la raíz: `RAE_HTTP_MAX_ASSETS` (máximo de recursos por captura, 40 por defecto) y `RAE_ALLOW_PRIVATE` (mismo sentido que arriba).

## Cuánto cuesta / límites del plan gratis

| | Render free | PocketHost en tu móvil | Docker en tu PC | VPS |
|---|---|---|---|---|
| Precio | $0 | $0 | $0 | ~$4-6/mes |
| Duerme tras 15 min sin uso | Sí (despierta en ~1 min) | No (mientras el Modo hosting esté activo) | No | No |
| IP de salida | Datacenter (algunos sitios la castigan) | Residencial/móvil (la mejor posible) | La de tu casa | Datacenter |
| Interactivo (navegador embebido) | Sí | No (sin Chrome en Android) | Sí | Sí |
| RAM | 512 MB | La de tu móvil | La de tu PC | La que contrates |
| Ideal para | Probar y uso personal | Sitios quisquillosos con la IP | Uso en casa | Uso serio/compartido |

---

*¿Algo no funcionó como se describe? Abre un issue en el repositorio describiendo qué paso y qué viste: esta guía se mejora con casos reales.*
