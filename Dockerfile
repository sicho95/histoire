FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/edge && /opt/edge/bin/pip install --no-cache-dir 'edge-tts==7.4.2'
ENV PATH="/opt/edge/bin:$PATH" NODE_ENV=production DATA_DIR=/data PORT=8080
WORKDIR /app
COPY . .
RUN npm ci && npm --prefix server install --omit=dev --no-audit --no-fund && npm run build
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server/index.mjs"]
