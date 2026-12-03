#!/bin/sh
# ---------------------------------------------------------------------------
# rae-web · arranque del servidor de captura
#
# Qué hace este script (en orden):
#   1. Si el binario de Obscura existe, lo arranca como motor ligero de
#      navegador (puerto interno 9333) y espera a que responda.
#   2. Si Obscura no existe (o no responde), no pasa nada: el servidor usará
#      Chromium/Playwright como motor de respaldo.
#   3. Arranca la API en el puerto que diga la plataforma ($PORT), o 8000 si
#      nadie lo define. Así funciona igual en Render, Railway, Fly, Docker
#      o tu propia máquina.
# ---------------------------------------------------------------------------
set -e

PORT="${PORT:-8000}"
OBSCURA_PORT="${OBSCURA_PORT:-9333}"

if command -v obscura >/dev/null 2>&1; then
  echo "[rae-web] arrancando Obscura (motor ligero) en el puerto $OBSCURA_PORT..."
  obscura serve --port "$OBSCURA_PORT" --allow-private-network &

  # esperar hasta 20 segundos a que el CDP de Obscura responda
  i=0
  while [ "$i" -lt 40 ]; do
    if python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:$OBSCURA_PORT/json/version', timeout=2)" 2>/dev/null; then
      echo "[rae-web] Obscura está listo."
      break
    fi
    i=$((i+1))
    sleep 0.5
  done
  export RAE_OBSCURA_WS="ws://127.0.0.1:$OBSCURA_PORT/devtools/browser"
else
  echo "[rae-web] Obscura no está instalado: se usará Chromium (Playwright) como motor."
fi

echo "[rae-web] arrancando la API en el puerto $PORT..."
exec uvicorn app.main:app --host 0.0.0.0 --port "$PORT"
