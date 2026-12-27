# Seguridad

## Modelo de amenazas

rae-web maneja **tráfico capturado del usuario**, que puede contener cookies,
tokens y sesiones vivas. El diseño asume:

- La web estática es de confianza (se ejecuta donde el usuario la aloja).
- No hay servidor de captura: la captura es manual (cURL/HAR) con la sesión e IP del usuario.

## Web estática (docs/)

- **Sin envíos de datos**: los cURL/HAR pegados se procesan en el navegador;
  no hay telemetría, analytics ni CDNs, y la app no hace `fetch` externos.
- **XSS**: todo el contenido renderizado (URLs, headers, bodies) pasa por
  `escapeHtml()` antes de inyectarse al DOM. No se usa `innerHTML` con datos
  crudos del usuario más allá de ese escape.
- **Almacenamiento**: proyectos en `localStorage` del dispositivo del usuario,
  sin sincronización externa.
- **Saneado obligatorio**: contraseñas, cookies, tokens, correos, códigos SSO
  y claves de terceros se redactan al importar y antes de generar, incluidas
  variantes camelCase (`authToken`, `userPassword`), parámetros sensibles en
  el fragmento de la URL (`#access_token=…`), en Referer/Location y en cuerpos
  JSON, form, XML y multipart. Un secreto escrito en prosa dentro de una nota
  o en un nombre puesto a mano no es detectable: revisa antes de compartir. Los clientes
  leen referencias `RAE_*` desde variables de entorno; OpenAPI declara la
  autenticación solo por nombre. Aun así, revisa cualquier cliente antes de compartirlo.

## Reporte de vulnerabilidades

Abre un issue privado en el repositorio o contacta al mantenedor. No
explotes servicios de terceros con esta herramienta.

## Uso responsable

rae-web se creó para que personas sin PC propia puedan usar la técnica de
"reverse API" sobre servicios que ellas mismas usan. Respeta los términos de
servicio de los sitios que capturas, no la uses para eludir paywalls,
protecciones de acceso o límites de uso, y no capture datos de terceros sin
autorización.
