// Transport Socket.IO: koneksi keluar dari core ke gateway namespace `/events`.
//
// Inti "tanpa ribet dashboard": core hanya CONNECT lalu SUBSCRIBE ke '*'.
// Tidak ada webhook yang didaftarkan, tidak ada public URL, tidak ada SSRF.

import { io, Socket } from 'socket.io-client';
import type { Bot, GatewayEvent } from './bot';
import type { Config } from './config';
import { logger } from './logger';

const log = logger.child('socketio');

interface ServerMessage {
  type: 'event' | 'subscribed' | 'unsubscribed' | 'error' | 'pong';
  payload?: { event: string; sessionId: string; data: Record<string, unknown> };
  code?: string;
  message?: string;
}

let counter = 0;

export function startSocketIo(cfg: Config, bot: Bot): Socket {
  const url = `${cfg.gatewayUrl.replace(/\/$/, '')}/events`;
  log.info(`Menyambung ke gateway events: ${url} (session=${cfg.botSession})`);

  const socket: Socket = io(url, {
    auth: { apiKey: cfg.apiKey },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 10_000,
  });

  const subscribe = () => {
    socket.emit(
      'message',
      { type: 'subscribe', sessionId: cfg.botSession, events: ['*'], requestId: `sub-${++counter}` },
      (ack: ServerMessage | undefined) => {
        if (ack?.type === 'subscribed') log.info(`Tersubscribe semua event (session '${cfg.botSession}'). Bot siap.`);
        else if (ack?.type === 'error') log.error(`Subscribe ditolak: ${ack.code} — ${ack.message}`);
      },
    );
  };

  socket.on('connect', () => {
    log.info(`Terhubung (socket ${socket.id}). Mengirim subscribe…`);
    subscribe(); // (re)subscribe tiap connect, termasuk setelah reconnect
  });

  socket.on('message', (msg: ServerMessage) => {
    if (msg?.type === 'event' && msg.payload) {
      const { event, sessionId, data } = msg.payload;
      void bot.dispatch(event as GatewayEvent, sessionId, data ?? {});
    } else if (msg?.type === 'error') {
      log.warn(`Pesan error dari gateway: ${msg.code} — ${msg.message}`);
    }
  });

  socket.on('connect_error', (err: Error) => log.warn(`connect_error: ${err.message} (mencoba ulang…)`));
  socket.on('disconnect', (reason: string) => log.warn(`Terputus dari gateway: ${reason}`));

  return socket;
}
