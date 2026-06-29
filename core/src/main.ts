// Entry point botwolf-core.
//
// Boot: baca config → GatewayClient + bind bot → muat rules/ → health server →
//       sambung Socket.IO (subscribe '*') → pastikan session ada (scan QR sekali).
//
// "Fast source code changing": ubah file di rules/ → restart proses → rule baru aktif.
// Saat dev (`tsx watch`), menyimpan file otomatis me-restart proses ini.

import { createServer } from 'node:http';
import { loadConfig } from './config';
import { GatewayClient, ensureSession } from './gateway';
import { bot } from './bot';
import { loadRules } from './loader';
import { startSocketIo } from './transport';
import { logger } from './logger';

const log = logger.child('main');

// Jaring pengaman: error tak tertangkap tidak boleh menjatuhkan core — log lalu lanjut.
process.on('unhandledRejection', (reason) => {
  log.warn('unhandledRejection (ditangani):', reason instanceof Error ? reason.message : String(reason));
});
process.on('uncaughtException', (err) => {
  log.error('uncaughtException (ditangani, proses lanjut):', err instanceof Error ? err.stack || err.message : String(err));
});

function startHealthServer(port: number, isReady: () => boolean) {
  createServer((req, res) => {
    if ((req.url || '').startsWith('/readyz')) {
      const ok = isReady();
      res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: ok ? 'ready' : 'not-ready' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
  }).listen(port, () => log.info(`Health server di :${port} (/healthz, /readyz)`));
}

async function bootstrap(): Promise<void> {
  const cfg = loadConfig();
  log.info('botwolf-core mulai…');

  const gateway = new GatewayClient(cfg.gatewayUrl, cfg.apiKey);
  bot.bindGateway(gateway, { commandPrefix: cfg.commandPrefix });

  const count = await loadRules();
  const s = bot.stats();
  log.info(`Memuat ${count} file rule → ${s.matchers} matcher, ${s.listeners} listener, ${s.middlewares} middleware.`);

  const socket = startSocketIo(cfg, bot);
  startHealthServer(cfg.port, () => socket.connected);
  void ensureSession(gateway, cfg);

  const shutdown = (sig: string) => {
    log.info(`${sig} diterima — menutup…`);
    socket.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  log.error('Gagal boot:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
