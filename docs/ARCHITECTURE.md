# Arquitectura de rae-web

## Visión general

rae-web es una PWA estática: la importación es manual (cURL/HAR) desde el
navegador del usuario, con su sesión y su IP. No hay servidor de captura ni
automatización de navegador en datacenter.

```
Importar (cURL/HAR) → Curar → Generar (11 salidas) → Descargar ZIP/copy
                         │
                         ▼
              core compartido (docs/js/core/)
 model.js · parsers.js · sanitize.js · schema.js · codegen.js · zip.js
        (determinista, sin IA, sin dependencias, testeado)
```

## Flujo de datos detallado

### 1. Importación (2 vías de entrada)

| Vía | Cómo | Dónde se procesa |
|---|---|---|
| **cURL** | "Copiar como cURL" de DevTools → pegar | `parsers.js parseCurl()` en el navegador |
| **HAR** | "Guardar todo como HAR" → subir archivo | `parsers.js parseHar()` en el navegador |

Ambas vías producen el mismo modelo: `HttpCall[]` (method, url, headers,
query, cookies, requestBody, responseBody, status, mimeType…).

### 2. Curación

El usuario marca (`selected`) qué llamadas se vuelven funciones y les da
nombre (`endpointName`). La preselección automática usa `isUseful` (respuesta
textual/JSON con estado 2xx–4xx) y excluye assets (.js/.css/.html). Nada se
envía a ningún servidor: todo vive en `localStorage`.

### 3. Generación (determinista, sin IA)

`codegen.js` expone `GENERATORS` con 11 salidas. Cada generador recibe el
`Project` y produce archivos `{name, language, content}`:

- **Python** (`requests` + Session, cookies persistentes)
- **JavaScript** (fetch nativo Node 18+)
- **TypeScript** (interfaces + package.json con tsx)
- **Go** (`net/http` + cliente con timeout)
- **Java** (`java.net.http.HttpClient`, Java 11+)
- **C#** (`HttpClient`)
- **PHP** (stream context)
- **Ruby** (`Net::HTTP`)
- **C** (libcurl)
- **PowerShell 7** (`Invoke-RestMethod`)
- **OpenAPI 3.0** (paths + securitySchemes detectados del tráfico)

Convención heredada de reverse-api-engineer: una función por
endpoint, y el `main()` de ejemplo usa `demoCall()` (la primera llamada con
respuesta JSON). El saneado obligatorio redacta credenciales, cookies,
tokens, correos y claves; los clientes leen variables de entorno `RAE_*`.
`schema.js` infiere esquemas/DTOs desde cuerpos JSON y clasifica flujos
(populares, recientes, ranking, tendencia, búsqueda, predictivo, detalle,
capítulos y páginas).

### 4. Empaquetado

`zip.js` implementa ZIP (método STORE) sin dependencias: cabeceras locales,
directorio central, CRC32 tabulado y nombres UTF-8. Funciona idéntico en
navegador y Node (así lo testean los 64 tests del core).

## Seguridad

- La web estática no envía datos a ningún tercero (sin telemetría, sin CDN).
- El saneado se aplica al importar, guardar y generar; las pruebas fallan si
  un secreto de fixture aparece en cualquier salida.
- Ver [SECURITY.md](SECURITY.md).

## Decisiones de diseño

| Decisión | Por qué |
|---|---|
| Web estática + JS vanilla | Cero dependencias, cero build, hostable gratis en cualquier lado; ideal para el uso "sin PC propia" |
| Core determinista sin IA | El usuario pidió modo manual sin depender de agentes: el resultado es instantáneo, reproducible y offline |
| ZIP implementado a mano | Evita JSZip (300 KB) en móvil; 100 líneas y testeado |
| Android-first (375px, touch, PWA) | Prioridad explícita del encargo: barra inferior, targets de 44px, safe-area, instalable |
