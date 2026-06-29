// Server botwolf-gateway: REST API + dashboard + Socket.IO events.
//
// Entry point. Membuat HTTP server, memasang EventBus (Socket.IO), SessionManager,
// route REST (auth via X-API-Key), dan menyajikan dashboard statis di "/".

import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './config';
import { EventBus } from './events';
import { SessionManager, HttpError, type MediaInput } from './session';
import { logger } from './logger';

const log = logger.child('server');
const __dirname = dirname(fileURLToPath(import.meta.url));

// Redam noise dekripsi libsignal/Baileys (Bad MAC, dst.) yang tidak berbahaya — sering
// muncul saat nomor yang sama dipakai aktif di HP sembari bot terhubung. Pesan tetap terkirim.
const NOISE = /Bad MAC|Failed to decrypt|Session error|Closing (stale|open)|session_cipher|queue_job|decryptWith/i;
for (const m of ['log', 'error', 'warn'] as const) {
  const orig = console[m].bind(console);
  console[m] = (...args: unknown[]) => {
    if (NOISE.test(args.map((a) => String(a)).join(' '))) return;
    orig(...args);
  };
}

// Jaring pengaman proses: error tak tertangkap (mis. dari internal Baileys saat nomor
// dipakai aktif di HP lain) TIDAK boleh menjatuhkan gateway — log lalu lanjut.
process.on('unhandledRejection', (reason) => {
  log.warn('unhandledRejection (ditangani):', reason instanceof Error ? reason.message : String(reason));
});
process.on('uncaughtException', (err) => {
  log.error('uncaughtException (ditangani, proses lanjut):', err instanceof Error ? err.stack || err.message : String(err));
});

async function main() {
  const cfg = loadConfig();
  const bootAt = Date.now();
  const app = express();
  app.use(express.json({ limit: '64mb' }));

  const http = createServer(app);
  const bus = new EventBus(http, cfg.apiKey);
  const sessions = new SessionManager(cfg, bus);

  // ── Auth: semua /api/* kecuali /api/health butuh X-API-Key ──
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/') || req.path.startsWith('/api/health')) return next();
    const key =
      req.header('x-api-key') || (req.header('authorization') || '').replace(/^Bearer\s+/i, '');
    if (key !== cfg.apiKey) return res.status(401).json({ error: 'unauthorized' });
    next();
  });

  const api = express.Router();

  // Helper: bungkus handler async + map error → HTTP.
  const h =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        const out = await fn(req, res);
        if (!res.headersSent) res.json(out);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 400;
        log.warn(`${req.method} ${req.path} → ${status}: ${err instanceof Error ? err.message : err}`);
        res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
      }
    };

  const media = (req: Request): MediaInput => ({
    url: req.body.url,
    base64: req.body.base64,
    mimetype: req.body.mimetype,
    filename: req.body.filename,
    caption: req.body.caption,
  });

  // ── Health ──
  api.get('/health/ready', (_req, res) => res.json({ status: 'ok' }));
  api.get('/health/live', (_req, res) => res.json({ status: 'ok' }));

  // Info runtime gateway (uptime server).
  api.get('/info', (_req, res) => res.json({ startedAt: bootAt, uptimeMs: Date.now() - bootAt, now: Date.now() }));

  // ── Session ──
  api.get('/sessions', h(async () => sessions.list()));
  api.post('/sessions', h(async (req) => sessions.create(String(req.body.name || 'default'))));
  api.get('/sessions/:id', h(async (req) => sessions.view(sessions.get(req.params.id))));
  api.delete('/sessions/:id', h(async (req, res) => {
    await sessions.remove(req.params.id);
    res.status(204).end();
  }));
  api.post('/sessions/:id/start', h(async (req) => sessions.start(req.params.id)));
  api.post('/sessions/:id/stop', h(async (req) => sessions.stop(req.params.id)));
  api.post('/sessions/:id/logout', h(async (req) => sessions.logout(req.params.id)));
  api.post('/sessions/:id/pairing-code', h(async (req) => ({
    code: await sessions.get(req.params.id).requestPairingCode(String(req.body.phoneNumber || '')),
  })));
  api.get('/sessions/:id/qr', h(async (req) => ({ qrCode: sessions.get(req.params.id).qr ?? null })));
  api.get('/sessions/:id/chats', h(async (req) =>
    sessions.get(req.params.id).getChats(req.query.limit ? parseInt(String(req.query.limit), 10) : undefined),
  ));

  // ── Kirim pesan ──
  const M = '/sessions/:id/messages';
  api.post(`${M}/send-text`, h(async (req) => sessions.get(req.params.id).sendText(req.body.chatId, req.body.text)));
  api.post(`${M}/reply`, h(async (req) =>
    sessions.get(req.params.id).reply(req.body.chatId, req.body.quotedMessageId, req.body.text),
  ));
  api.post(`${M}/react`, h(async (req) => {
    await sessions.get(req.params.id).react(req.body.chatId, req.body.messageId, req.body.emoji);
    return { success: true };
  }));
  api.post(`${M}/send-image`, h(async (req) => sessions.get(req.params.id).sendMedia(req.body.chatId, media(req), 'image')));
  api.post(`${M}/send-video`, h(async (req) => sessions.get(req.params.id).sendMedia(req.body.chatId, media(req), 'video')));
  api.post(`${M}/send-audio`, h(async (req) => sessions.get(req.params.id).sendMedia(req.body.chatId, media(req), 'audio')));
  api.post(`${M}/send-document`, h(async (req) => sessions.get(req.params.id).sendMedia(req.body.chatId, media(req), 'document')));
  api.post(`${M}/send-sticker`, h(async (req) => sessions.get(req.params.id).sendMedia(req.body.chatId, media(req), 'sticker')));
  api.post(`${M}/send-location`, h(async (req) =>
    sessions.get(req.params.id).sendLocation(req.body.chatId, {
      latitude: req.body.latitude,
      longitude: req.body.longitude,
      description: req.body.description,
    }),
  ));
  api.post(`${M}/forward`, h(async (req) =>
    sessions.get(req.params.id).forward(req.body.fromChatId, req.body.toChatId, req.body.messageId),
  ));
  api.post(`${M}/send-interactive`, h(async (req) =>
    sessions.get(req.params.id).sendInteractive(req.body.chatId, req.body.payload ?? req.body),
  ));

  // ── Presence ──
  api.post('/sessions/:id/chats/typing', h(async (req) => {
    await sessions.get(req.params.id).sendChatState(req.body.chatId, req.body.state);
    return { success: true };
  }));

  app.use('/api', api);

  // ── Dashboard statis ──
  app.use(express.static(join(__dirname, '..', 'public')));

  await sessions.boot();
  http.listen(cfg.port, () => {
    log.info(`botwolf-gateway jalan di http://localhost:${cfg.port}`);
    log.info(`  Dashboard : http://localhost:${cfg.port}`);
    log.info(`  REST API  : http://localhost:${cfg.port}/api`);
    log.info(`  Events    : ws://localhost:${cfg.port}/events`);
  });

  const shutdown = (sig: string) => {
    log.info(`${sig} diterima — menutup…`);
    http.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  log.error('Gagal boot:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
