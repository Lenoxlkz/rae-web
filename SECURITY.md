# Seguridad

## Modelo de amenazas

rae-web maneja **tráfico capturado del usuario**, que puede contener cookies,
tokens y sesiones vivas. El diseño asume:

- La web estática es de confianza (se ejecuta donde el usuario la aloja).
- El servidor de captura es una superficie expuesta opcional.

## Web estática (app/)

- **Sin envíos de datos**: los cURL/HAR pegados se procesan en el navegador;
  no hay telemetría, analytics ni CDNs. El único `fetch` externo es el que el
  usuario configura explícitamente hacia SU servidor de captura.
- **XSS**: todo el contenido renderizado (URLs, headers, bodies) pasa por
  `escapeHtml()` antes de inyectarse al DOM. No se usa `innerHTML` con datos
  crudos del usuario más allá de ese escape.
- **Almacenamiento**: proyectos en `localStorage` del dispositivo del usuario,
  sin sincronización externa.
- **Aviso al usuario**: las credenciales viajan incrustadas en los clientes
  generados (convención rae de cero configuración). El README generado lo
  advierte; quien comparta un cliente debe sanitizarlo primero.

## Servidor de captura (server/)

- **SSRF**: se rechazan URLs con esquema no HTTP(S), hosts de loopback/privados
  (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, ::1, fe80::), `localhost`
  y `metadata.google.internal`. La resolución DNS se re-verifica tras
  `getaddrinfo` (anti DNS-rebinding básico). `RAE_ALLOW_PRIVATE=1` desactiva
  la protección SOLO para desarrollo local (así se probaron los E2E).
- **Sesiones y WebSocket (S-3)**: `/api/capture/start` devuelve un `token`
  que el WS interactivo (`/ws/capture/{sid}?token=…`) exige; sin él cierra
  con 4403. El 409 de «sesión en curso» sigue devolviendo el `session_id`
  (necesario para que la pestaña del dueño reconecte tras recargar), pero
  quien solo vea ese 409 no puede conectarse al WS ni inyectar input en el
  navegador embebido. **Limitación residual**: `GET /api/capture/{sid}`,
  `/stop`, `/har` y `DELETE` no exigen token (compatibilidad con la UI y los
  tests): quien conozca el sid puede leer la captura o parar la sesión,
  aunque no controlar el navegador.
- **Recursos**: UNA captura activa a la vez (409 «Ya hay una captura en
  curso» a la segunda), máximo 20 sesiones almacenadas (las terminadas más
  antiguas se recortan), cuerpos truncados a 64 KB, sesiones purgadas tras
  su ventana de vida.
- **Navegador**: Obscura corre sin estado persistente por defecto; para el
  fallback Chromium se lanza headless con contexto limpio por sesión.
- **CORS**: `*` para desarrollo. EN PRODUCCIÓN: cámbialo al origen de tu web
  (ver docs/DEPLOY.md).

## Reporte de vulnerabilidades

Abre un issue privado en el repositorio o contacta al mantenedor. No
explotes servicios de terceros con esta herramienta.

## Uso responsable

rae-web se creó para que personas sin PC propia puedan usar la técnica de
"reverse API" sobre servicios que ellas mismas usan. Respeta los términos de
servicio de los sitios que capturas, no la uses para eludir paywalls,
protecciones de acceso o límites de uso, y no capture datos de terceros sin
autorización.
