# botwolf-wa-version

WhatsApp bot **code-first**. Project mandiri dengan dua bagian:

- **`gateway/`** — gateway WhatsApp ramping (**Baileys — tanpa Chromium**): kelola session, login via QR / pairing-code, kirim pesan, list chat, dashboard, dan memancarkan event real-time. Konsepnya mirip OpenWA tapi jauh lebih ringan dan jadi milik project ini sendiri.
- **`core/`** — rule engine **code-first** bergaya **node-telegram-bot-api / Telegraf**. Di sinilah otak bot.

Masalah OpenWA yang dipecahkan: membuat webhook / event handler harus manual lewat dashboard dan mencari event yang tepat. Di botwolf, **kamu cukup menulis kode di `core/rules/`**. Tambah file → restart container `core` → perilaku baru langsung aktif. **Tidak ada satu pun yang perlu diklik di dashboard.**

---

## Arsitektur

```
                WhatsApp (WA Web)
                       │  Baileys (WebSocket, tanpa Chromium)
          ┌────────────▼─────────────┐
          │      botwolf-gateway      │   = ./gateway (project ini)
          │  session · QR/pairing     │   - REST API + dashboard di :2785
          │  Socket.IO /events        │   - pancarkan event ternormalisasi
          └──────┬───────────▲────────┘
   event (push)  │           │  REST: kirim teks / reply / react / media
  via Socket.IO  │           │  (X-API-Key)
          ┌──────▼───────────┴────────┐
          │       botwolf-core        │   = ./core (otak bot)
          │  subscribe '*'  →  Bot     │   - tsx jalankan TypeScript langsung
          │  rules/  (DSL telegram)    │   - edit → restart → rule baru aktif
          └────────────────────────────┘
```

**Kenapa Socket.IO, bukan webhook?** Core hanya membuka koneksi keluar ke gateway lalu `subscribe` ke semua event (`*`). Tidak ada webhook yang perlu didaftarkan, tidak ada public URL, tidak ada SSRF, **tidak ada interaksi dashboard**. Inilah realisasi paling murni dari "tanpa ribet".

---

## Quick start

```bash
cd botwolf-wa-version
cp .env.example .env
#  edit .env → set GATEWAY_MASTER_KEY (mis: openssl rand -hex 32)

docker compose up -d --build
```

Lalu **sekali saja**:

1. Buka dashboard gateway: <http://localhost:2785> → masukkan API key (= `GATEWAY_MASTER_KEY`).
2. Core sudah otomatis membuat session `botwolf` dan men-start-nya. Login dengan salah satu:
   - **Scan QR** yang tampil di dashboard (WhatsApp → Perangkat tertaut), atau
   - Klik **Pairing code**, masukkan nomor telepon → masukkan 8-karakter kode di HP (WhatsApp → Perangkat tertaut → Tautkan dengan nomor telepon).
3. Setelah status **ready**, kirim pesan ke nomor itu:
   - Ketik **`/start`** → muncul **menu interaktif** (list/tombol). Tap opsi, atau balas *angka/nama* opsi.
   - Di grup: **tag bot dulu** lalu `/start` (mis. `@botwolf /start`).
   - kirim kata `mantap` → bot beri reaksi 👍

   > Catatan: tombol/list interaktif WhatsApp **tidak selalu ter-render** di akun pribadi (tergantung versi/akun).
   > Karena itu menu selalu menyertakan daftar bernomor — kalau tombol tak muncul, cukup **balas angkanya**.

```bash
docker compose logs -f botwolf-core      # lihat log bot
```

---

## Loop "fast source code changing"

### Produksi (edit → rebuild → restart)

```bash
# edit core/rules/start.rule.ts ...
docker compose up -d --build botwolf-core
```

Gateway & session WhatsApp tetap login (data di volume `gateway-data`) — **tidak perlu scan QR ulang**. Rule baru aktif dalam hitungan detik.

### Hot-reload (tanpa rebuild)

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up botwolf-core
# simpan file di core/rules/ → tsx watch me-restart core otomatis (<2 dtk)
```

### Tercepat: core di host, gateway di Docker

```bash
docker compose up -d botwolf-gateway       # gateway saja di Docker
cd core && npm install
GATEWAY_URL=http://localhost:2785 GATEWAY_API_KEY=<GATEWAY_MASTER_KEY> npm run dev
```

---

## Menulis rule (DSL)

Setiap file di `core/rules/` meng-import singleton `bot` lalu mendaftarkan handler. Loader memuat semua file otomatis (urut nama; prefix angka untuk mengatur urutan, mis. `00-` middleware lebih dulu). **Menambah rule = cukup taruh file baru di `rules/`.**

```ts
import { bot } from '../src/bot';

bot.command('start', (ctx) => ctx.reply('Halo!'));            // /start
bot.command(['help', 'menu'], (ctx) => ctx.reply('...'));     // beberapa nama
bot.command('echo', (ctx) => ctx.send(ctx.args.join(' ')));   // ctx.args
bot.onText(/^ulangi:\s*(.+)$/i, (ctx) => ctx.reply(ctx.match![1])); // regex
bot.hears('mantap', (ctx) => ctx.react('👍'));                // substring/regex
bot.on('message', (ctx) => console.log(ctx.text));            // semua pesan
bot.on('message.reaction', (ctx) => console.log(ctx.data));   // event non-pesan
bot.use(async (ctx, next) => { /* middleware */ await next(); });
bot.catch((err, ctx) => console.error(err));                  // error global
```

### Objek `ctx`

| Properti | Keterangan |
| --- | --- |
| `ctx.text` | isi teks pesan |
| `ctx.chatId` / `ctx.from` / `ctx.author` | id chat / pengirim / pengirim asli di grup |
| `ctx.isGroup` / `ctx.fromMe` | apakah dari grup / dari diri sendiri |
| `ctx.match` | hasil match regex (onText/hears) |
| `ctx.command` / `ctx.args` | nama command & argumennya |
| `ctx.message` | pesan ternormalisasi penuh (id, media, quotedMessage, location, …) |
| `ctx.data` | payload mentah event (untuk event non-pesan) |
| `ctx.sessionId` | session asal (balasan otomatis ke session yang benar) |
| `ctx.state` | object bebas untuk berbagi data antar-middleware |

### Aksi `ctx`

| Method | Aksi |
| --- | --- |
| `ctx.reply(text)` | balas (mengutip pesan) |
| `ctx.send(text)` | kirim ke chat (tanpa kutip) |
| `ctx.react(emoji)` | beri reaksi (string kosong = hapus) |
| `ctx.replyWithImage({url\|base64, caption})` | kirim gambar |
| `ctx.replyWithDocument({url\|base64, filename})` | kirim dokumen |
| `ctx.typing('typing'\|'recording'\|'paused')` | indikator mengetik |
| `ctx.gateway` | akses penuh client REST gateway |
| `ctx.stop()` | hentikan matcher/listener berikutnya |

Urutan eksekusi: **middleware** (`use`) → **matcher** (`command` → `onText` → `hears`, urut registrasi) → **listener** (`on('message')`). `ctx.stop()` menghentikan sisanya.

---

## Struktur folder

```
botwolf-wa-version/
├── docker-compose.yml          # gateway + core
├── docker-compose.dev.yml      # override hot-reload untuk core
├── .env.example
│
├── gateway/                    # gateway WhatsApp ramping (Baileys, tanpa Chromium)
│   ├── Dockerfile              # node:22-slim (tanpa Chromium)
│   ├── src/
│   │   ├── server.ts           # REST API + dashboard + boot
│   │   ├── session.ts          # Session (Baileys) + SessionManager + normalisasi
│   │   ├── events.ts           # Socket.IO /events (auth + rooms + emit)
│   │   ├── config.ts · logger.ts
│   └── public/index.html       # dashboard (QR + pairing code, kelola session)
│
└── core/                       # rule engine code-first
    ├── Dockerfile              # node:22-slim, tanpa Chromium, jalan via tsx
    ├── src/
    │   ├── bot.ts              # ◄ MODULE bot: tipe + Bot + dispatch + singleton
    │   ├── gateway.ts          # client REST + bootstrap session
    │   ├── transport.ts        # socket.io-client → gateway /events
    │   ├── loader.ts · config.ts · logger.ts · main.ts
    └── rules/                  # ◄── DI SINILAH KAMU MENULIS PERILAKU BOT
        ├── 00-logging.middleware.ts · 10-ignore-self.middleware.ts
        ├── start · help · ping · echo · id · react-keyword · events.example
```

---

## Konfigurasi (env)

Lihat `.env.example`. Yang penting:

| Var | Default | Fungsi |
| --- | --- | --- |
| `GATEWAY_MASTER_KEY` | — (wajib) | API key tunggal: auth gateway + auth core |
| `BOT_SESSION` | `*` | session yang didengarkan (`*` = semua) |
| `BOT_AUTOCREATE_SESSION` | `true` | buat + start session saat boot |
| `COMMAND_PREFIX` | `/` | prefix command |
| `IGNORE_SELF` | `true` | abaikan pesan sendiri (cegah loop) |
| `DOWNLOAD_MEDIA` | `true` | sertakan media masuk (base64) di event |

---

## Catatan

- **Gateway mandiri**: dibangun dari `./gateway` memakai **Baileys** (WebSocket, tanpa Chromium/Puppeteer), bukan fork OpenWA. Image-nya `node:22-slim` murni — ringan & cepat di-build.
- **Type-check**: `cd core && npm run typecheck` (runtime pakai tsx tanpa build); idem untuk `gateway/`.
- **Trust model**: rule adalah kode first-party tepercaya (jalan in-process seperti bot Telegram), bukan plugin pihak ketiga ber-sandbox.
- **Durabilitas**: transport Socket.IO bersifat live; pesan yang tiba saat core sedang restart (beberapa detik) tidak di-buffer. Cukup untuk bot reaktif; bila perlu jaminan antrian bisa ditambah transport webhook+queue kemudian.
- **Multi-session**: gateway mendukung banyak session; `BOT_SESSION=*` membuat core menangani semuanya.
