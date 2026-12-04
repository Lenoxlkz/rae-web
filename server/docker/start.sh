#!/bin/sh
# ---------------------------------------------------------------------------
# rae-web · arranque del servidor de captura
#
# Obscura NO se arranca aquí: lo gestiona el servidor bajo demanda
# (_ObscuraManager en app/main.py). Motivo: en el plan free de Render
# (512 MB), Obscura siempre-corriendo + Chrome del modo interactivo
# superaban la memoria y el contenedor moría con OOM a mitad de sesión.
# Ahora: Obscura se arranca cuando el motor auto lo necesita y se APAGA
# mientras hay una sesión interactiva (Chrome) activa.
#
# Arranca la API en el puerto que diga la plataforma ($PORT), o 8000 si
# nadie lo define. Funciona igual en Render, Railway, Fly, Docker o tu
# propia máquina.
# ---------------------------------------------------------------------------
set -e

PORT="${PORT:-8000}"
OBSCURA_PORT="${OBSCURA_PORT:-9333}"
export RAE_OBSCURA_PORT="$OBSCURA_PORT"
export RAE_OBSCURA_WS="ws://127.0.0.1:$OBSCURA_PORT/devtools/browser"

if command -v obscura >/dev/null 2>&1; then
  echo "[rae-web] Obscura disponible (se arrancará bajo demanda)."
else
  echo "[rae-web] Obscura no está instalado: se usará Chromium (Playwright) como motor."
fi

echo "[rae-web] arrancando la API en el puerto $PORT..."
exec uvicorn app.main:app --host 0.0.0.0 --port "$PORT"
