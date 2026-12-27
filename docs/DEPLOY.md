# Despliegue y captura manual

La web ya está publicada en https://lenoxlkz.github.io/rae-web/ y no necesitas
desplegar nada para usarla. Si haces un fork, publica la carpeta `docs/` con
GitHub Pages (Settings → Pages → Deploy from a branch → `main` / `docs`).
No hay servidor de captura que desplegar.

## Captura en el propio móvil con eruda

**¿Qué es?** Una forma de capturar las peticiones de cualquier sitio web **desde tu propio celular, sin PC, sin instalar nada y sin desplegar ningún servidor**. Usamos **[eruda-plus](https://github.com/masgzy/eruda-plus)** (basado en [eruda](https://github.com/liriliri/eruda)), una consola de desarrollador para la web móvil que se abre con un marcador (bookmarklet).

**Por qué va primero:** es la vía con menos pasos y menos piezas que pueden fallar — no hay cuenta que crear, ni servidor que desplegar, ni despertares de servicios dormidos. Instalas el marcador una vez (un minuto) y capturas en cualquier web, siempre. Y como es tu propio Chrome el que navega, **las peticiones salen con tus cookies y tu IP** — la misma que la web espera de ti.

rae-web no captura automáticamente desde un servidor: las IP de datacenter suelen ser castigadas por los sitios. La captura manual con tu navegador, sesión e IP es la vía soportada.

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

Sube el archivo HAR (o pega el cURL) en https://lenoxlkz.github.io/rae-web/ → pantalla **Importar** → pestaña **HAR** (o **cURL**) → genera tu cliente de API, listo para conectar con el plugin y la app consumidora. Todo se procesa dentro de tu propio navegador; tus tokens y cookies no salen de tu dispositivo.

### Si algo falla

| Problema | Solución |
| --- | --- |
| No aparece el panel | Ese sitio bloquea scripts externos (CSP). Prueba con un navegador que tenga DevTools, como Lemur. |
| Faltan peticiones | eruda solo ve lo que pasa **después** de abrirlo. Si recargas la página, se cierra: vuelve a tocar el favorito y repite la acción. |
| Faltan cookies de sesión | Las cookies HttpOnly no son visibles desde un script. Es una limitación del método. |
| Toqué el favorito y no pasó nada | Seguramente tocaste la búsqueda de Google. Elige la sugerencia con la estrella. |

> **Si un sitio desconfía de tu IP**, el navegador de esta opción es el tuyo: la captura sale por tu IP residencial/móvil con tu sesión real, que es justo lo que el sitio espera ver.

## Caché de la PWA

> **Caché de la web (importante si sincronizas cambios de la web):** la web es una PWA con *service worker* (`docs/sw.js`) que guarda los archivos en una caché local para funcionar offline. Esa caché se llama `rae-web-vNN` y el SW solo la renueva cuando el **número de versión sube**. Si un cambio toca un archivo de la lista `ASSETS` de `sw.js` (por ejemplo `js/core/codegen.js`, el generador), la persona que hace el commit **debe elevar `rae-web-vNN` en el mismo commit**. Sin ese cambio de número, los navegadores que ya visitaron la web se quedan con la versión vieja de la caché aunque el servidor ya sirva la nueva: en la práctica, "no funciona pero el deploy está al día". Pasó entre la revisión 6 y la 10 de este repo (cambios en `codegen.js` sin bump de caché) y es la primera cosa que hay que revisar cuando alguien reporte que la web no refleja los últimos cambios.
