// Event bus real-time berbasis Socket.IO (namespace `/events`).
//
// Kontrak ini SENGAJA dibuat sama persis dengan yang diharapkan botwolf-core
// (lihat core/src/transport.ts), sehingga core tidak perlu diubah:
//   - auth      : handshake.auth.apiKey (atau header x-api-key)
//   - subscribe : client emit('message', { type:'subscribe', sessionId, events, requestId })
//   - event     : server emit('message', { type:'event', payload:{event,sessionId,data}, timestamp })

import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import { logger } from './logger';

const log = logger.child('events');

export type GatewayEventName =
  | 'message.received'
  | 'message.sent'
  | 'message.ack'
  | 'message.revoked'
  | 'message.reaction'
  | 'session.status'
  | 'session.qr'
  | 'session.authenticated'
  | 'session.disconnected';

const room = (sessionId: string, event: string) => `session:${sessionId}:${event}`;

export class EventBus {
  private readonly io: Server;

  constructor(http: HttpServer, apiKey: string) {
    this.io = new Server(http, { cors: { origin: true }, path: '/socket.io' });
    const ns = this.io.of('/events');

    // Auth saat handshake.
    ns.use((socket, next) => {
      const auth = socket.handshake.auth as { apiKey?: string } | undefined;
      const key = auth?.apiKey || (socket.handshake.headers['x-api-key'] as string | undefined);
      if (key !== apiKey) return next(new Error('unauthorized'));
      next();
    });

    ns.on('connection', (socket) => {
      log.info(`client tersambung: ${socket.id}`);
      socket.on('message', (msg: { type?: string; sessionId?: string; events?: string[]; requestId?: string }, ack?: (r: unknown) => void) => {
        const ts = new Date().toISOString();
        if (msg?.type === 'subscribe') {
          const sessionId = msg.sessionId || '*';
          const events = Array.isArray(msg.events) && msg.events.length ? msg.events : ['*'];
          for (const e of events) void socket.join(room(sessionId, e));
          log.debug(`${socket.id} subscribe session=${sessionId} events=${events.join(',')}`);
          ack?.({ type: 'subscribed', sessionId, events, requestId: msg.requestId, timestamp: ts });
        } else if (msg?.type === 'unsubscribe') {
          const prefix = `session:${msg.sessionId || '*'}:`;
          for (const r of socket.rooms) if (r.startsWith(prefix)) void socket.leave(r);
          ack?.({ type: 'unsubscribed', sessionId: msg.sessionId, requestId: msg.requestId, timestamp: ts });
        } else if (msg?.type === 'ping') {
          ack?.({ type: 'pong', requestId: msg.requestId, timestamp: ts });
        }
      });
      socket.on('disconnect', () => log.info(`client terputus: ${socket.id}`));
    });

    log.info('Socket.IO /events siap');
  }

  /** Pancarkan event ke semua subscriber yang relevan (termasuk wildcard). */
  emit(sessionId: string, event: GatewayEventName, data: Record<string, unknown>): void {
    const message = { type: 'event', payload: { event, sessionId, data }, timestamp: new Date().toISOString() };
    this.io
      .of('/events')
      .to(room(sessionId, event))
      .to(room(sessionId, '*'))
      .to(room('*', event))
      .to(room('*', '*'))
      .emit('message', message);
  }
}
