# ---------------------------------------------------------------------------
# rae-web · servidor de captura (imagen Docker todo-en-uno)
#
# La imagen incluye:
#   - La API (FastAPI + uvicorn)
#   - Obscura (motor ligero, se descarga solo durante el build, ~70 MB)
#   - Chromium vía Playwright (motor de respaldo por si Obscura falla)
#
# Uso local:
#   docker build -t rae-web-server .
#   docker run -p 8000:8000 rae-web-server
#
# En Render / Railway / Fly no hay que hacer nada especial: detectan este
# Dockerfile y le pasan el puerto por la variable de entorno PORT.
# ---------------------------------------------------------------------------
FROM python:3.12-slim

# --- Obscura: descargar el binario oficial según la arquitectura -----------
# (x86_64 en la mayoría de PCs y nubes; aarch64 en ARM / Apple Silicon)
#
# OJO con libatomic1: Playwright (>=1.65) enlaza su binario node contra
# libatomic.so.1, y la imagen python:3.12-slim (Debian 13 "trixie") NO la
# incluye. Sin este paquete, `playwright install` muere en el build con
# "error while loading shared libraries: libatomic.so.1" (exit 127).
# Se instala AQUÍ, antes de tocar Playwright (incidente 2026-12-04).
#
# xvfb: pantalla virtual para el modo headed opcional del interactivo
# (RAE_INTERACTIVE_HEADED=1). Cloudflare Turnstile a veces entra en bucle de
# recargas cuando el navegador da señales de headless; con Xvfb el Chrome es
# headed de verdad. Instalado en la imagen pero solo consume memoria si el
# env lo activa (en el plan free de 512 MB conviene dejarlo apagado).
ARG OBSCURA_VERSION=v0.2.8
ARG TARGETARCH
RUN set -e; \
    apt-get update && \
    apt-get install -y --no-install-recommends \
        curl ca-certificates libatomic1 libstdc++6 xvfb && \
    rm -rf /var/lib/apt/lists/*; \
    case "${TARGETARCH:-amd64}" in \
      arm64) OBSCURA_ARCH=aarch64 ;; \
      *)     OBSCURA_ARCH=x86_64 ;; \
    esac; \
    curl -fsSL \
      "https://github.com/h4ckf0r0day/obscura/releases/download/${OBSCURA_VERSION}/obscura-${OBSCURA_ARCH}-linux.tar.gz" \
      -o /tmp/obscura.tar.gz && \
    tar -xzf /tmp/obscura.tar.gz -C /tmp && \
    install -m 755 /tmp/obscura /usr/local/bin/obscura && \
    rm -rf /tmp/obscura.tar.gz /tmp/obscura

# --- Python + dependencias --------------------------------------------------
# Chromium (respaldo ligero) + Google Chrome estable (motor interactivo:
# UA/userAgentData reales, necesarios para pasar Cloudflare Turnstile).
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && python -m playwright install chromium --with-deps \
    && python -m playwright install chrome --with-deps

# --- Código de la API -------------------------------------------------------
COPY app/ ./app/
COPY docker/start.sh /start.sh
RUN chmod +x /start.sh

ENV RAE_ALLOW_PRIVATE=0 \
    RAE_CAPTURE_TIMEOUT_S=120

EXPOSE 8000

CMD ["/start.sh"]
