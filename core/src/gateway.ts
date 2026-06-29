// Client REST ke botwolf-gateway + bootstrap session.
//
// Kontrak (cocok dengan gateway/src/server.ts):
//   Auth  : header X-API-Key
//   Kirim : POST /api/sessions/:id/messages/send-text|reply|react|...
//   Sesi  : /api/sessions ...

import axios, { AxiosInstance, AxiosError } from 'axios';
import type { MediaOptions } from './bot';
import type { Config } from './config';
import { logger } from './logger';

const log = logger.child('gateway');

export interface MessageResult {
  messageId: string;
  timestamp: number;
}
export interface SessionInfo {
  id: string;
  name: string;
  status: string;
  [k: string]: unknown;
}

export interface InteractivePayload {
  kind: 'list' | 'buttons';
  text: string;
  title?: string;
  buttonText?: string;
  footer?: string;
  rows?: { id: string; title: string; description?: string }[];
  buttons?: { id: string; text: string }[];
}

export class GatewayClient {
  private readonly http: AxiosInstance;

  constructor(baseUrl: string, apiKey: string, timeoutMs = 20_000) {
    this.http = axios.create({
      baseURL: `${baseUrl.replace(/\/$/, '')}/api`,
      timeout: timeoutMs,
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    });
  }

  // Session
  async listSessions(): Promise<SessionInfo[]> {
    return (await this.http.get<SessionInfo[]>('/sessions')).data;
  }
  async getSession(id: string): Promise<SessionInfo> {
    return (await this.http.get<SessionInfo>(`/sessions/${id}`)).data;
  }
  async createSession(name: string): Promise<SessionInfo> {
    return (await this.http.post<SessionInfo>('/sessions', { name })).data;
  }
  async startSession(id: string): Promise<SessionInfo> {
    return (await this.http.post<SessionInfo>(`/sessions/${id}/start`, {})).data;
  }
  async getQrCode(id: string): Promise<{ qrCode?: string }> {
    return (await this.http.get(`/sessions/${id}/qr`)).data;
  }
  async listChats(id: string, limit?: number): Promise<unknown[]> {
    return (await this.http.get(`/sessions/${id}/chats`, { params: { limit } })).data;
  }

  // Kirim pesan
  sendText(sessionId: string, chatId: string, text: string): Promise<MessageResult> {
    return this.post(sessionId, 'send-text', { chatId, text });
  }
  reply(sessionId: string, chatId: string, quotedMessageId: string, text: string): Promise<MessageResult> {
    return this.post(sessionId, 'reply', { chatId, quotedMessageId, text });
  }
  async react(sessionId: string, chatId: string, messageId: string, emoji: string): Promise<void> {
    await this.post(sessionId, 'react', { chatId, messageId, emoji });
  }
  sendImage(sessionId: string, chatId: string, media: MediaOptions): Promise<MessageResult> {
    return this.post(sessionId, 'send-image', { chatId, ...media });
  }
  sendVideo(sessionId: string, chatId: string, media: MediaOptions): Promise<MessageResult> {
    return this.post(sessionId, 'send-video', { chatId, ...media });
  }
  sendAudio(sessionId: string, chatId: string, media: MediaOptions): Promise<MessageResult> {
    return this.post(sessionId, 'send-audio', { chatId, ...media });
  }
  sendDocument(sessionId: string, chatId: string, media: MediaOptions): Promise<MessageResult> {
    return this.post(sessionId, 'send-document', { chatId, ...media });
  }
  sendSticker(sessionId: string, chatId: string, media: MediaOptions): Promise<MessageResult> {
    return this.post(sessionId, 'send-sticker', { chatId, ...media });
  }
  sendLocation(
    sessionId: string,
    chatId: string,
    loc: { latitude: number; longitude: number; description?: string },
  ): Promise<MessageResult> {
    return this.post(sessionId, 'send-location', { chatId, ...loc });
  }
  forward(sessionId: string, fromChatId: string, toChatId: string, messageId: string): Promise<MessageResult> {
    return this.post(sessionId, 'forward', { fromChatId, toChatId, messageId });
  }
  sendInteractive(sessionId: string, chatId: string, payload: InteractivePayload): Promise<MessageResult> {
    return this.post(sessionId, 'send-interactive', { chatId, payload });
  }
  async sendChatState(sessionId: string, chatId: string, state: 'typing' | 'recording' | 'paused'): Promise<void> {
    await this.http.post(`/sessions/${sessionId}/chats/typing`, { chatId, state });
  }

  private async post<T = MessageResult>(sessionId: string, action: string, body: unknown): Promise<T> {
    try {
      return (await this.http.post<T>(`/sessions/${sessionId}/messages/${action}`, body)).data;
    } catch (err) {
      if (err instanceof AxiosError) {
        const detail = JSON.stringify(err.response?.data ?? err.message);
        log.error(`Gateway ${action} (session ${sessionId}) gagal status=${err.response?.status}: ${detail}`);
        throw new Error(`Gateway ${action} gagal: ${detail}`);
      }
      throw err;
    }
  }
}

/**
 * Pastikan ada satu session WhatsApp di gateway (opsional, default ON).
 * Bila belum ada session bernama cfg.sessionName → buat + start, lalu arahkan
 * operator scan QR di dashboard (sekali). Best-effort: gagal ≠ menjatuhkan bot.
 */
export async function ensureSession(client: GatewayClient, cfg: Config): Promise<void> {
  if (!cfg.autoCreateSession) {
    log.info('BOT_AUTOCREATE_SESSION=false — lewati pembuatan session otomatis.');
    return;
  }
  try {
    const sessions = await client.listSessions();
    let session = sessions.find((s) => s.name === cfg.sessionName);
    if (!session) {
      log.info(`Membuat session '${cfg.sessionName}'…`);
      session = await client.createSession(cfg.sessionName);
    } else {
      log.info(`Session '${cfg.sessionName}' sudah ada (id=${session.id}, status=${session.status}).`);
    }
    const status = String(session.status || '').toLowerCase();
    const live = ['ready', 'authenticated', 'authenticating', 'qr_ready', 'initializing', 'connected'];
    if (!live.includes(status)) {
      log.info(`Menjalankan session '${cfg.sessionName}' (id=${session.id})…`);
      await client.startSession(session.id);
    }
    log.info('─────────────────────────────────────────────────────────────');
    log.info(`  Session '${cfg.sessionName}' siap dipasangkan. Scan QR di dashboard (sekali):`);
    log.info(`    ${cfg.gatewayUrl}`);
    log.info('─────────────────────────────────────────────────────────────');
  } catch (err) {
    log.warn('Bootstrap session gagal (lanjut tanpa auto-create):', err instanceof Error ? err.message : err);
  }
}
