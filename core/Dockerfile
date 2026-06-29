# botwolf-core — image ramping, TANPA Chromium (semua kerja WA ada di gateway).
# Menjalankan TypeScript langsung via tsx → tidak ada build step, mendukung loop
# "edit rule → restart container → rule baru aktif".

FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production

# Install dependency dulu (layer cache). Dengan NODE_ENV=production hanya
# dependencies yang terpasang — tsx ada di dependencies, jadi cukup untuk runtime.
COPY package*.json ./
RUN npm install --no-audit --no-fund

# Kode + rule.
COPY tsconfig.json ./
COPY src ./src
COPY rules ./rules

EXPOSE 3100
USER node

CMD ["npm", "run", "start"]
