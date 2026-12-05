# Arquitectura de rae-web

## Visión general

rae-web tiene dos partes desacopladas que se pueden usar por separado:

```
┌──────────────────────────────────────────────────────────────────┐
│  PARTE 1 · Web estática (app/) — corre 100% en el navegador      │
│                                                                  │
│  ┌──────────┐   ┌────────────┐   ┌───────────┐   ┌────────────┐  │
│  │ Capturar │──▶│   Curar    │──▶│  Generar  │──▶│ Descargar  │  │
│  │ cURL/HAR │   │ selección  │   │ 11 salidas│   │ ZIP/copy   │  │
│  │ /server  │   │ y nombres  │   │ OpenAPI   │   │            │  │
│  └──────────┘   └────────────┘   └───────────┘   └────────────┘  │
│        │               │                │                         │
│        └───────────────┴────────┬───────┘                         │
│                                ▼                                 │
│                   core compartido (docs/js/core/)                  │
│         model.js · parsers.js · codegen.js · zip.js              │
│         (determinista, sin IA, sin dependencias, testeado)        │
└──────────────────────────────────────────────────────────────────┘
                                 │ opcional
                                 ▼
┌──────────────────────────────────────────────────────────────────┐
│  PARTE 2 · Servidor de captura (server/) — autoalojado            │
│                                                                  │
│  FastAPI :8000 ──connectOverCDP──▶ Obscura (Rust, V8) :9333       │
│      │        motor auto: obscura → fallback playwright/chromium  │
│      ▼                                                           │
│  sesiones → llamadas JSON / HAR 1.2 → formato core rae-web        │
└──────────────────────────────────────────────────────────────────┘
```

## Flujo de datos detallado

### 1. Captura (3 vías de entrada)

| Vía | Cómo | Dónde se procesa |
|---|---|---|
| **cURL** | "Copiar como cURL" de DevTools → pegar | `parsers.js parseCurl()` en el navegador |
| **HAR** | "Guardar todo como HAR" → subir archivo | `parsers.js parseHar()` en el navegador |
| **Servidor** | Pestaña Capturar → POST `/api/capture/start` | `server/app/main.py` → Obscura/Playwright |

Las tres vías producen el mismo modelo: `HttpCall[]` (method, url, headers,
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

Convenciones heredadas de reverse-api-engineer: credenciales del tráfico
incrustadas para ejecución con **cero configuración**, una función por
endpoint, y el `main()` de ejemplo usa `demoCall()` (la primera llamada con
respuesta JSON). Headers volátiles (cookie, content-length, host) se excluyen
de los clientes para que el código sea reproducible.

### 4. Empaquetado

`zip.js` implementa ZIP (método STORE) sin dependencias: cabeceras locales,
directorio central, CRC32 tabulado y nombres UTF-8. Funciona idéntico en
navegador y Node (así lo testean los 60 tests del core).

## El papel de Obscura

Una web estática no puede ejecutar un navegador. El servidor de captura
resuelve eso con **Obscura**, un navegador headless en Rust:

- **Sin proceso Chromium**: renderizado nativo + V8, ~70 MB (vs ~300+ MB de Chromium).
- **Habla CDP** (Chrome DevTools Protocol): expone `ws://…/devtools/browser`.
- El servidor usa Playwright **solo como cliente de protocolo** con
  `chromium.connect_over_cdp()`, registrando `page.on("request"/"response")`.
- **Fallback automático**: si Obscura no responde, el motor `auto` reintenta
  con Chromium/Playwright normal.

Esta es exactamente la arquitectura pedida: "una web no puede ejecutar un
navegador verdad? Entonces al tener a Obscura la herramienta se vuelve más
sólida" — sí, y verificada con pruebas E2E reales (12/12).

## Seguridad

- La web estática no envía datos a ningún tercero (sin telemetría, sin CDN).
- El servidor rechaza URLs de red privada/loopback y metadata cloud
  (protección SSRF, testeada), limita sesiones concurrentes y el tamaño de
  cuerpos capturados.
- Ver [SECURITY.md](SECURITY.md).

## Decisiones de diseño

| Decisión | Por qué |
|---|---|
| Web estática + JS vanilla | Cero dependencias, cero build, hostable gratis en cualquier lado; ideal para el uso "sin PC propia" |
| Core determinista sin IA | El usuario pidió modo manual sin depender de agentes: el resultado es instantáneo, reproducible y offline |
| ZIP implementado a mano | Evita JSZip (300 KB) en móvil; 100 líneas y testeado |
| Android-first (375px, touch, PWA) | Prioridad explícita del encargo: barra inferior, targets de 44px, safe-area, instalable |
| Playwright como cliente CDP | Reutiliza el ecosistema maduro sin instalar Chromium cuando hay Obscura |
| Motor `mock` en el servidor | Permite CI sin red y pruebas de regresión deterministas |
