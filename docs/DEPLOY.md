# Despliegue

## La web (app/)

Es 100% estática. Cualquiera de estas opciones sirve:

### GitHub Pages
```bash
# en tu fork: Settings → Pages → Branch: main → / (root) o /docs
# o mueve app/ a docs/ si quieres la raíz del repo para el código
```

### Netlify / Vercel
Arrastra la carpeta `app/` a netlify.com/drop, o:
```bash
npx vercel deploy app/ --prod
```

### nginx
```nginx
server {
  listen 80;
  server_name rae.tudominio.com;
  root /var/www/rae-web/app;
  index index.html;
}
```

### Python rápido (LAN)
```bash
cd app && python -m http.server 8080
# en el móvil: http://IP-DE-TU-PC:8080
```

## El servidor de captura (server/)

### Requisitos
- Python 3.11+
- Opcional pero recomendado: binario de Obscura (~70 MB) de
  https://github.com/h4ckf0r0day/obscura/releases (elige
  `obscura-x86_64-linux.tar.gz` o tu arquitectura; builds con `-stealth`
  añaden fingerprint consistente).

### Manual
```bash
cd server
pip install -r requirements.txt
python -m playwright install chromium --with-deps   # solo para el fallback

# terminal 1: motor de navegador
obscura serve --port 9333

# terminal 2: API
export RAE_OBSCURA_WS=ws://127.0.0.1:9333/devtools/browser
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### Variables de entorno
| Variable | Default | Descripción |
|---|---|---|
| `RAE_OBSCURA_WS` | `ws://127.0.0.1:9333/devtools/browser` | WebSocket CDP de Obscura |
| `RAE_ALLOW_PRIVATE` | `0` | `1` permite capturar URLs privadas/loopback (solo desarrollo) |
| `RAE_CAPTURE_TIMEOUT_S` | `120` | Ventana de captura máxima |
| `RAE_MAX_SESSIONS` | `20` | Sesiones concurrentes máximas |
| `RAE_MAX_RESPONSE_BODY` | `65536` | Bytes máximos por cuerpo capturado |

### Docker
```bash
# opción A: compose (Obscura oficial + servidor)
cd server && docker compose up -d

# opción B: imagen todo-en-uno (mete el binario obscura en server/docker/)
docker build -t rae-web-server ./server
docker run -p 8000:8000 rae-web-server
```

> Nota: el Dockerfile todo-en-uno espera el binario de Obscura en
> `server/docker/obscura` (descárgalo de las releases oficiales; no se
> redistribuye en este repo por tamaño y para respetar sus releases).

### Detrás de un proxy
Expón solo el `:8000`; el CDP de Obscura (9333) debe quedar interno. Si
necesitas exponerlo, usa el token `OBSCURA_CDP_TOKEN` de Obscura y endurece
el CORS del servidor (hoy `*` para desarrollo).

## Endurecimiento para producción

1. Cambia `allow_origins=["*"]` por el origen exacto de tu web.
2. Añade rate-limiting (nginx `limit_req` o `slowapi`).
3. `RAE_ALLOW_PRIVATE=0` siempre fuera de desarrollo.
4. Ejecuta Obscura con usuario sin privilegios y `--storage-dir` efímero.
