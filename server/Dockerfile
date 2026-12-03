# rae-web capture server
# Uso: docker build -t rae-web-server . && docker run -p 8000:8000 rae-web-server
FROM python:3.12-slim

# Obscura se inyecta como binario (descárgalo de
# https://github.com/h4ckf0r0day/obscura/releases) o compílalo desde fuente.
# Este Dockerfile asume que copias el binario en server/docker/obscura
# y arranca ambos: obscura serve + uvicorn.

WORKDIR /srv

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && python -m playwright install chromium --with-deps

COPY app/ ./app/

# binario obscura opcional (apache-2.0, h4ckf0r0day/obscura)
COPY docker/obscura /usr/local/bin/obscura
RUN chmod +x /usr/local/bin/obscura

COPY docker/start.sh /start.sh
RUN chmod +x /start.sh

ENV RAE_OBSCURA_WS=ws://127.0.0.1:9333/devtools/browser \
    RAE_ALLOW_PRIVATE=0 \
    RAE_CAPTURE_TIMEOUT_S=120

EXPOSE 8000 9333

CMD ["/start.sh"]
