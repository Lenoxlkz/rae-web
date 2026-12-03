#!/bin/sh
# Arranca Obscura (CDP en 9333) y el servidor FastAPI (8000).
set -e

echo "[rae-web] iniciando obscura..."
obscura serve --port 9333 --allow-private-network &
OBSCURA_PID=$!

# esperar a que el CDP responda
for i in $(seq 1 30); do
  if curl -s -o /dev/null http://127.0.0.1:9333/json/version 2>/dev/null; then
    break
  fi
  sleep 0.5
done

echo "[rae-web] iniciando API..."
exec uvicorn app.main:app --host 0.0.0.0 --port 8000
