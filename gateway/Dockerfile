# botwolf-gateway — Node murni, TANPA Chromium.
# Engine WhatsApp memakai Baileys (WebSocket), jadi tidak butuh browser headless.

FROM node:22-slim

# curl untuk healthcheck compose.
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    DATA_DIR=/app/data

WORKDIR /app

COPY package*.json ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

EXPOSE 2785
CMD ["npm", "run", "start"]
