// ════════════════════════════════════════════════════════════════════
//  botwolf bot module — DSL bergaya node-telegram-bot-api / Telegraf.
//
//  Inilah satu-satunya "module" yang di-import file rule:
//      import { bot } from '../src/bot';
//      bot.command('start', (ctx) => ctx.reply('Halo!'));
//
//  Berisi: tipe pesan/konteks, normalisasi event → BotMessage, pembangun ctx,
//  kelas Bot (matcher + middleware + dispatch), dan singleton `bot`.
// ════════════════════════════════════════════════════════════════════

import type { GatewayClient } from './gateway';
import { logger } from './logger';

const log = logger.child('bot');

// ── Tipe ─────────────────────────────────────────────────────────────

/** Event yang dipancarkan gateway lewat Socket.IO `/events`. */
export type GatewayEvent =
  | 'message.received'
  | 'message.sent'
  | 'message.ack'
  | 'message.revoked'
  | 'message.reaction'
  | 'session.status'
  | 'session.qr'
  | 'session.authenticated'
  | 'session.disconnected';

/** Nama event ramah-developer untuk `bot.on(...)`. `'message'` == `'message.received'`. */
export type BotEventName = GatewayEvent | 'message';

export interface BotMedia {
  mimetype: string;
  filename?: string;
  data?: string; // base64
  omitted?: boolean;
  sizeBytes?: number;
}

/** Pesan WhatsApp ternormalisasi (shape sama seperti yang dikirim gateway). */
export interface BotMessage {
  id: string;
  sessionId: string;
  chatId: string;
  from: string;
  to: string;
  author?: string;
  body: string;
  type: string;
  timestamp: number;
  fromMe: boolean;
  isGroup: boolean;
  isStatusBroadcast?: boolean;
  /** true bila bot di-mention/di-tag atau pesan ini me-reply pesan bot. */
  mentionsMe?: boolean;
  /** Id opsi yang dipilih bila pesan ini balasan tombol/list interaktif. */
  selectedId?: string;
  mentionedIds?: string[];
  media?: BotMedia;
  quotedMessage?: { id: string; body: string };
  location?: { latitude: number; longitude: number; description?: string };
  raw: Record<string, unknown>;
}

export interface MediaOptions {
  url?: string;
  base64?: string;
  mimetype?: string;
  filename?: string;
  caption?: string;
}

export interface BotContext {
  event: BotEventName;
  sessionId: string;
  message?: BotMessage;
  data: Record<string, unknown>;

  text: string;
  chatId?: string;
  from?: string;
  author?: string;
  isGroup: boolean;
  fromMe: boolean;
  /** true bila bot di-mention/di-tag atau pesan ini me-reply pesan bot. */
  mentionsMe: boolean;
  /** Id opsi yang dipilih bila pesan ini balasan tombol/list interaktif. */
  selectedId?: string;

  match: RegExpMatchArray | null;
  command?: string;
  args: string[];
  state: Record<string, unknown>;

  reply(text: string): Promise<unknown>;
  send(text: string): Promise<unknown>;
  react(emoji: string): Promise<unknown>;
  replyWithImage(media: MediaOptions): Promise<unknown>;
  replyWithDocument(media: MediaOptions): Promise<unknown>;
  typing(state?: 'typing' | 'recording' | 'paused'): Promise<unknown>;
  /** Kirim menu interaktif (list / single-select). */
  sendList(
    text: string,
    opts: { title?: string; buttonText?: string; footer?: string; rows: { id: string; title: string; description?: string }[] },
  ): Promise<unknown>;
  /** Kirim tombol balas-cepat (quick reply). */
  sendButtons(text: string, opts: { footer?: string; buttons: { id: string; text: string }[] }): Promise<unknown>;
  gateway: GatewayClient;

  stop(): void;
  readonly stopped: boolean;
}

export type Handler = (ctx: BotContext) => unknown | Promise<unknown>;
export type Middleware = (ctx: BotContext, next: () => Promise<void>) => unknown | Promise<unknown>;
export type ErrorHandler = (err: unknown, ctx: BotContext) => unknown | Promise<unknown>;
export type HearsPattern = string | RegExp;

// ── Normalisasi event → BotMessage ──────────────────────────────────

function normalizeMessage(sessionId: string, data: Record<string, unknown>): BotMessage {
  const d = data as Partial<BotMessage> & Record<string, unknown>;
  return {
    id: String(d.id ?? ''),
    sessionId,
    chatId: String(d.chatId ?? d.from ?? ''),
    from: String(d.from ?? ''),
    to: String(d.to ?? ''),
    author: d.author as string | undefined,
    body: typeof d.body === 'string' ? d.body : '',
    type: String(d.type ?? 'unknown'),
    timestamp: Number(d.timestamp ?? 0),
    fromMe: Boolean(d.fromMe),
    isGroup: Boolean(d.isGroup),
    isStatusBroadcast: d.isStatusBroadcast as boolean | undefined,
    mentionsMe: Boolean(d.mentionsMe),
    selectedId: (d.selectedId as string | undefined) || undefined,
    mentionedIds: (d.mentionedIds as string[] | undefined) ?? [],
    media: d.media as BotMedia | undefined,
    quotedMessage: d.quotedMessage as BotMessage['quotedMessage'],
    location: d.location as BotMessage['location'],
    raw: data,
  };
}

function chatIdFromData(data: Record<string, unknown>): string | undefined {
  const v = data.chatId ?? data.from;
  return typeof v === 'string' ? v : undefined;
}

// ── Pembangun konteks ───────────────────────────────────────────────

function buildContext(args: {
  event: BotEventName;
  sessionId: string;
  data: Record<string, unknown>;
  message?: BotMessage;
  gateway: GatewayClient;
}): BotContext {
  const { event, sessionId, data, message, gateway } = args;
  const chatId = message?.chatId ?? chatIdFromData(data);
  let stopped = false;

  const need = (): { chatId: string; sessionId: string } => {
    if (!chatId) throw new Error(`Aksi butuh chatId, tapi event '${event}' tidak punya chat.`);
    return { chatId, sessionId };
  };

  return {
    event,
    sessionId,
    message,
    data,
    text: message?.body ?? '',
    chatId,
    from: message?.from,
    author: message?.author,
    isGroup: message?.isGroup ?? false,
    fromMe: message?.fromMe ?? false,
    mentionsMe: message?.mentionsMe ?? false,
    selectedId: message?.selectedId,
    match: null,
    command: undefined,
    args: [],
    state: {},

    reply(text) {
      const { chatId, sessionId } = need();
      return message?.id ? gateway.reply(sessionId, chatId, message.id, text) : gateway.sendText(sessionId, chatId, text);
    },
    send(text) {
      const { chatId, sessionId } = need();
      return gateway.sendText(sessionId, chatId, text);
    },
    react(emoji) {
      const { chatId, sessionId } = need();
      if (!message?.id) throw new Error('react() butuh pesan dengan id.');
      return gateway.react(sessionId, chatId, message.id, emoji);
    },
    replyWithImage(media) {
      const { chatId, sessionId } = need();
      return gateway.sendImage(sessionId, chatId, media);
    },
    replyWithDocument(media) {
      const { chatId, sessionId } = need();
      return gateway.sendDocument(sessionId, chatId, media);
    },
    typing(state = 'typing') {
      const { chatId, sessionId } = need();
      return gateway.sendChatState(sessionId, chatId, state);
    },
    sendList(text, opts) {
      const { chatId, sessionId } = need();
      return gateway.sendInteractive(sessionId, chatId, { kind: 'list', text, ...opts });
    },
    sendButtons(text, opts) {
      const { chatId, sessionId } = need();
      return gateway.sendInteractive(sessionId, chatId, { kind: 'buttons', text, ...opts });
    },
    gateway,

    stop() {
      stopped = true;
    },
    get stopped() {
      return stopped;
    },
  };
}

// ── Parser command ──────────────────────────────────────────────────

function parseCommand(body: string, prefix: string): { name: string; args: string[] } | null {
  const trimmed = body.trimStart();
  if (!prefix || !trimmed.startsWith(prefix)) return null;
  const tokens = trimmed.slice(prefix.length).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const name = tokens[0].split('@')[0].toLowerCase(); // buang sufiks @… (gaya Telegram)
  if (!name) return null;
  return { name, args: tokens.slice(1) };
}

interface MatchInfo {
  matched: boolean;
  regexMatch?: RegExpMatchArray | null;
  command?: string;
  args?: string[];
}
interface Matcher {
  label: string;
  test: (body: string, prefix: string) => MatchInfo;
  handler: Handler;
}

// ── Kelas Bot ───────────────────────────────────────────────────────

export class Bot {
  private readonly middlewares: Middleware[] = [];
  private readonly matchers: Matcher[] = [];
  private readonly listeners = new Map<BotEventName, Handler[]>();
  private readonly errorHandlers: ErrorHandler[] = [];
  private gateway!: GatewayClient;
  private commandPrefix = '/';

  bindGateway(gateway: GatewayClient, opts: { commandPrefix?: string } = {}): void {
    this.gateway = gateway;
    if (opts.commandPrefix !== undefined) this.commandPrefix = opts.commandPrefix;
  }

  use(mw: Middleware): this {
    this.middlewares.push(mw);
    return this;
  }

  command(name: string | string[], handler: Handler): this {
    const names = (Array.isArray(name) ? name : [name]).map((n) => n.toLowerCase());
    this.matchers.push({
      label: `command(${names.join('|')})`,
      handler,
      test: (body, prefix) => {
        const parsed = parseCommand(body, prefix);
        return parsed && names.includes(parsed.name)
          ? { matched: true, command: parsed.name, args: parsed.args }
          : { matched: false };
      },
    });
    return this;
  }

  onText(regex: RegExp, handler: Handler): this {
    this.matchers.push({
      label: `onText(${regex})`,
      handler,
      test: (body) => {
        const m = body.match(regex);
        return m ? { matched: true, regexMatch: m } : { matched: false };
      },
    });
    return this;
  }

  hears(pattern: HearsPattern, handler: Handler): this {
    const isRegex = pattern instanceof RegExp;
    this.matchers.push({
      label: `hears(${String(pattern)})`,
      handler,
      test: (body) => {
        if (isRegex) {
          const m = body.match(pattern as RegExp);
          return m ? { matched: true, regexMatch: m } : { matched: false };
        }
        return body.toLowerCase().includes((pattern as string).toLowerCase())
          ? { matched: true }
          : { matched: false };
      },
    });
    return this;
  }

  on(event: BotEventName, handler: Handler): this {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
    return this;
  }

  catch(handler: ErrorHandler): this {
    this.errorHandlers.push(handler);
    return this;
  }

  /** Dipanggil transport untuk tiap event dari gateway. */
  async dispatch(event: GatewayEvent, sessionId: string, data: Record<string, unknown>): Promise<void> {
    const isMessage = event === 'message.received' || event === 'message.sent';
    const message = isMessage ? normalizeMessage(sessionId, data) : undefined;
    const ctx = buildContext({ event, sessionId, data, message, gateway: this.gateway });
    try {
      await this.runMiddleware(ctx, () => this.runMatchersAndListeners(event, ctx));
    } catch (err) {
      await this.handleError(err, ctx);
    }
  }

  private async runMiddleware(ctx: BotContext, final: () => Promise<void>): Promise<void> {
    const stack = [...this.middlewares];
    let i = -1;
    const next = async (): Promise<void> => {
      i += 1;
      if (ctx.stopped) return;
      if (i < stack.length) await stack[i](ctx, next);
      else await final();
    };
    await next();
  }

  private async runMatchersAndListeners(event: GatewayEvent, ctx: BotContext): Promise<void> {
    if (event === 'message.received' && ctx.message) {
      const body = ctx.message.body;
      for (const m of this.matchers) {
        if (ctx.stopped) break;
        const info = m.test(body, this.commandPrefix);
        if (!info.matched) continue;
        ctx.match = info.regexMatch ?? null;
        ctx.command = info.command;
        ctx.args = info.args ?? [];
        await this.runHandler(m.label, m.handler, ctx);
      }
    }
    const targets: BotEventName[] = event === 'message.received' ? [event, 'message'] : [event];
    for (const t of targets) {
      for (const h of this.listeners.get(t) ?? []) {
        if (ctx.stopped) break;
        await this.runHandler(`on(${t})`, h, ctx);
      }
    }
  }

  private async runHandler(label: string, handler: Handler, ctx: BotContext): Promise<void> {
    try {
      await handler(ctx);
    } catch (err) {
      log.error(`Handler '${label}' error:`, err instanceof Error ? err.message : err);
      await this.handleError(err, ctx);
    }
  }

  private async handleError(err: unknown, ctx: BotContext): Promise<void> {
    if (this.errorHandlers.length === 0) {
      log.error('Error tak tertangani:', err instanceof Error ? err.stack || err.message : err);
      return;
    }
    for (const h of this.errorHandlers) {
      try {
        await h(err, ctx);
      } catch (inner) {
        log.error('Error di dalam bot.catch:', inner);
      }
    }
  }

  stats(): { middlewares: number; matchers: number; listeners: number } {
    let listeners = 0;
    for (const l of this.listeners.values()) listeners += l.length;
    return { middlewares: this.middlewares.length, matchers: this.matchers.length, listeners };
  }
}

/** Singleton yang di-import semua rule. */
export const bot = new Bot();
