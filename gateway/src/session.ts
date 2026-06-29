// Manajemen session WhatsApp di atas Baileys (@whiskeysockets/baileys).
//
// Baileys = implementasi WhatsApp Web murni WebSocket — TANPA Chromium/Puppeteer.
// Ringan, QR & pairing-code native. Auth dipersist via useMultiFileAuthState
// (tahan restart). Event WA dinormalisasi ke shape netral yang sama seperti yang
// dikonsumsi core, jadi mengganti engine TRANSPARAN buat core.

import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import qrcode from 'qrcode';
import pino from 'pino';
import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  Browsers,
  generateWAMessageFromContent,
  generateMessageIDV2,
  normalizeMessageContent,
  isJidGroup,
  isJidBroadcast,
  isJidStatusBroadcast,
  isJidNewsletter,
  DisconnectReason,
  downloadMediaMessage,
  jidNormalizedUser,
  type WAMessage,
  type BinaryNode,
  type proto,
} from '@whiskeysockets/baileys';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import type { Config } from './config';
import type { EventBus } from './events';
import { logger } from './logger';
import { RateLimiter, sleep, rand, clamp } from './rate-limiter';

/** Bangun agent proxy dari URL (socks:// → SOCKS, selain itu HTTP(S)). */
function buildProxyAgent(url: string) {
  return url.startsWith('socks') ? new SocksProxyAgent(url) : new HttpsProxyAgent(url);
}

type WASocket = ReturnType<typeof makeWASocket>;
const log = logger.child('session');
const blogger = pino({ level: 'silent' }); // logger internal Baileys (senyap)

export type SessionStatus =
  | 'disconnected'
  | 'initializing'
  | 'qr_ready'
  | 'authenticating'
  | 'ready'
  | 'failed';

interface SessionMeta {
  id: string;
  name: string;
  createdAt: number;
}

export interface MediaInput {
  url?: string;
  base64?: string;
  mimetype?: string;
  filename?: string;
  caption?: string;
}
export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';
export interface MessageResult {
  messageId: string;
  timestamp: number;
}

// ── Helper JID: netral (<phone>@c.us) ↔ Baileys (<phone>@s.whatsapp.net) ──
const NEUTRAL = '@c.us';
const WA_USER = '@s.whatsapp.net';

function toNeutral(jid?: string | null): string {
  if (!jid) return '';
  if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter') || jid.endsWith('@lid')) {
    return jid;
  }
  try {
    return jidNormalizedUser(jid).replace(/@s\.whatsapp\.net$/, NEUTRAL);
  } catch {
    return jid.replace(/@s\.whatsapp\.net$/, NEUTRAL);
  }
}
function toWa(jid: string): string {
  if (jid.endsWith(NEUTRAL)) return jid.replace(/@c\.us$/, WA_USER);
  return jid;
}

// ── Ekstraksi isi pesan Baileys ──
function getContent(m?: proto.IMessage | null): proto.IMessage | null | undefined {
  // Buka semua pembungkus (ephemeral / viewOnce / viewOnceV2 / editedMessage / dll).
  return m ? normalizeMessageContent(m) : m;
}
function getText(m?: proto.IMessage | null): string {
  const c = getContent(m);
  return (
    c?.conversation ||
    c?.extendedTextMessage?.text ||
    c?.imageMessage?.caption ||
    c?.videoMessage?.caption ||
    c?.documentMessage?.caption ||
    c?.buttonsResponseMessage?.selectedDisplayText ||
    c?.listResponseMessage?.title ||
    c?.templateButtonReplyMessage?.selectedDisplayText ||
    ''
  );
}
/** Id opsi yang dipilih dari pesan interaktif (button/list/native flow). */
function getSelectedId(m?: proto.IMessage | null): string | undefined {
  const c = getContent(m);
  if (!c) return undefined;
  if (c.buttonsResponseMessage?.selectedButtonId) return c.buttonsResponseMessage.selectedButtonId;
  if (c.listResponseMessage?.singleSelectReply?.selectedRowId) return c.listResponseMessage.singleSelectReply.selectedRowId;
  if (c.templateButtonReplyMessage?.selectedId) return c.templateButtonReplyMessage.selectedId;
  const nf = c.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (nf) {
    try {
      const o = JSON.parse(nf) as { id?: string };
      if (o?.id) return String(o.id);
    } catch { /* abaikan */ }
  }
  return undefined;
}
function getType(m?: proto.IMessage | null): string {
  const c = getContent(m);
  if (!c) return 'unknown';
  if (c.conversation || c.extendedTextMessage) return 'text';
  if (c.buttonsResponseMessage || c.listResponseMessage || c.templateButtonReplyMessage || c.interactiveResponseMessage)
    return 'text';
  if (c.imageMessage) return 'image';
  if (c.videoMessage) return 'video';
  if (c.audioMessage) return c.audioMessage.ptt ? 'voice' : 'audio';
  if (c.documentMessage) return 'document';
  if (c.stickerMessage) return 'sticker';
  if (c.locationMessage) return 'location';
  if (c.contactMessage || c.contactsArrayMessage) return 'contact';
  return 'unknown';
}
function getContextInfo(m?: proto.IMessage | null): proto.IContextInfo | null | undefined {
  const c = getContent(m);
  return (
    c?.extendedTextMessage?.contextInfo ??
    c?.imageMessage?.contextInfo ??
    c?.videoMessage?.contextInfo ??
    c?.documentMessage?.contextInfo ??
    c?.stickerMessage?.contextInfo ??
    c?.audioMessage?.contextInfo
  );
}
function mapStatus(s?: number | null): string {
  switch (s) {
    case 0: return 'failed';
    case 1: return 'pending';
    case 2: return 'sent';
    case 3: return 'delivered';
    case 4: return 'read';
    case 5: return 'read';
    default: return 'pending';
  }
}

async function toBuffer(m: MediaInput): Promise<Buffer> {
  if (m.base64) return Buffer.from(m.base64, 'base64');
  if (m.url) {
    const res = await fetch(m.url);
    if (!res.ok) throw new Error(`unduh media gagal: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  throw new Error('media butuh url atau base64');
}

/** Estimasi durasi "mengetik" proporsional panjang teks (~40 WPM) + sesekali jeda mikir. */
function typingMsFor(text: string): number {
  let ms = (text?.length || 0) * 30; // ~30 ms/char
  if (Math.random() < 0.1) ms += rand(600, 2500); // jeda mikir sesekali
  return clamp(ms, 1200, 9000);
}

// ── Pesan interaktif (button / list) via Baileys native flow ──
export interface InteractiveRow {
  id: string;
  title: string;
  description?: string;
}
export interface InteractivePayload {
  kind: 'list' | 'buttons';
  text: string;
  title?: string;
  buttonText?: string;
  footer?: string;
  rows?: InteractiveRow[];
  buttons?: { id: string; text: string }[];
}

function buildInteractiveContent(p: InteractivePayload): proto.IMessage {
  let nativeButtons: { name: string; buttonParamsJson: string }[];
  if (p.kind === 'list') {
    const sections = [
      {
        title: p.title || 'Menu',
        rows: (p.rows || []).map((r) => ({ header: '', title: r.title, description: r.description || '', id: r.id })),
      },
    ];
    nativeButtons = [
      { name: 'single_select', buttonParamsJson: JSON.stringify({ title: p.buttonText || 'Buka Menu', sections }) },
    ];
  } else {
    nativeButtons = (p.buttons || []).map((b) => ({
      name: 'quick_reply',
      buttonParamsJson: JSON.stringify({ display_text: b.text, id: b.id }),
    }));
  }
  // interactiveMessage di TOP-LEVEL (TANPA wrapper viewOnceMessage).
  // Wrapper viewOnce membuat WhatsApp WEB/Desktop memperlakukannya sebagai "pesan
  // sekali lihat" → konten tidak tampil di web. Render tombol di HP ditentukan oleh
  // additionalNodes (biz/native_flow/biz_bot) di sendInteractive, bukan wrapper ini.
  return {
    interactiveMessage: {
      body: { text: p.text },
      footer: { text: p.footer || '' },
      header: { title: p.title || '', subtitle: '', hasMediaAttachment: false },
      nativeFlowMessage: { buttons: nativeButtons },
    },
  } as proto.IMessage;
}

// ─────────────────────────────────────────────────────────────────────
// Satu session = satu socket Baileys.
// ─────────────────────────────────────────────────────────────────────
export class Session {
  status: SessionStatus = 'disconnected';
  qr?: string; // data URL
  phone?: string;
  pushName?: string;
  /** Epoch ms saat session terakhir mencapai 'ready' (untuk hitung lama aktif). */
  readyAt?: number;

  private sock?: WASocket;
  private saveCreds?: () => Promise<void>;
  private stopping = false;
  private reconnectAttempts = 0;
  private readonly authPath: string;
  /** Cache pesan terakhir (untuk reply/react/forward yang butuh objek pesan asli). */
  private readonly recent = new Map<string, WAMessage>();
  private readonly chats = new Map<string, { id: string; name?: string; lastMessage?: string; timestamp: number }>();
  private readonly limiter: RateLimiter;
  /** JID (neutral) yang pernah MENGIRIM pesan masuk ke bot — untuk mode reply-only. */
  private readonly inboundFrom = new Set<string>();
  /** Ring buffer status kirim terakhir (delivered?) — untuk auto-pause kesehatan. */
  private readonly recentSent: { id: string; delivered: boolean }[] = [];
  private healthPaused = false;

  constructor(
    readonly meta: SessionMeta,
    private readonly cfg: Config,
    private readonly bus: EventBus,
  ) {
    this.authPath = join(cfg.authDir, this.meta.id);
    this.limiter = new RateLimiter(cfg.rl);
  }

  /** Tuple browser realistis & stabil (bukan 'Baileys') untuk fingerprint perangkat. */
  private browserTuple(): [string, string, string] {
    const make = (Browsers as unknown as Record<string, ((b: string) => [string, string, string]) | undefined>)[
      this.cfg.browserOs
    ];
    try {
      return make ? make(this.cfg.browserName) : Browsers.macOS('Desktop');
    } catch {
      return Browsers.macOS('Desktop');
    }
  }

  /**
   * Simulasi perilaku manusia sebelum kirim: baca pesan (dengan jeda) → indikator
   * "mengetik…" selama durasi proporsional panjang teks → paused. Mengurangi sinyal
   * "respons bot instan". Dipanggil DI DALAM giliran rate limiter (mengisi jeda).
   */
  private async humanize(jid: string, text: string, quotedKey?: proto.IMessageKey): Promise<void> {
    if (!this.cfg.humanize || !this.sock) return;
    const sock = this.sock;
    // 1) Tandai dibaca (bila balasan) dengan jeda kecil — bukan instan.
    if (quotedKey) {
      await sleep(rand(800, 3000));
      try {
        await sock.readMessages([quotedKey]);
      } catch {
        /* abaikan */
      }
    }
    // 2) Indikator mengetik; presence Baileys expired ~10s → kirim ulang tiap 6s.
    const typingMs = typingMsFor(text);
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
    let elapsed = 0;
    while (elapsed < typingMs) {
      const step = Math.min(6000, typingMs - elapsed);
      await sleep(step);
      elapsed += step;
      if (elapsed < typingMs) await sock.sendPresenceUpdate('composing', jid).catch(() => {});
    }
    await sock.sendPresenceUpdate('paused', jid).catch(() => {});
  }

  private setStatus(s: SessionStatus, extra: Record<string, unknown> = {}) {
    this.status = s;
    this.bus.emit(this.meta.id, 'session.status', { status: s, ...extra });
  }

  private ensure(): WASocket {
    if (!this.sock) throw new Error('session belum aktif (panggil start dulu)');
    return this.sock;
  }

  private me(): string {
    return this.sock?.user?.id ? toNeutral(this.sock.user.id) : '';
  }

  /** JID milik sendiri (nomor + LID bila ada) — untuk mendeteksi mention/reply ke bot. */
  private selfJids(): string[] {
    const u = this.sock?.user as { id?: string; lid?: string } | undefined;
    const out: string[] = [];
    for (const j of [u?.id, u?.lid]) {
      if (!j) continue;
      try { out.push(jidNormalizedUser(j)); } catch { /* abaikan */ }
    }
    return out;
  }

  async start(): Promise<void> {
    if (this.sock) return;
    this.stopping = false;
    this.setStatus('initializing');

    const { state, saveCreds } = await useMultiFileAuthState(this.authPath);
    this.saveCreds = saveCreds;

    // Versi WA Web terbaru. Wajib di environment ini: versi bundel Baileys ditolak
    // server WhatsApp (handshake 405). try/catch → fallback ke default bila fetch gagal.
    let version: [number, number, number] | undefined;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch {
      /* pakai default bundel Baileys */
    }

    // Proxy opsional (IP residensial/seluler = faktor terbesar mengurangi deteksi).
    let agent: ReturnType<typeof buildProxyAgent> | undefined;
    if (this.cfg.proxyUrl) {
      try {
        agent = buildProxyAgent(this.cfg.proxyUrl);
        log.info(`session ${this.meta.id} memakai proxy ${this.cfg.proxyUrl.replace(/:[^:@/]+@/, ':***@')}`);
      } catch (e) {
        log.warn('proxy gagal di-init (lanjut tanpa proxy):', e instanceof Error ? e.message : e);
      }
    }

    const sock = makeWASocket({
      version,
      auth: state,
      logger: blogger,
      printQRInTerminal: false,
      // Identitas perangkat realistis & STABIL (bukan 'Baileys') — tampil sebagai linked device wajar.
      browser: this.browserTuple(),
      markOnlineOnConnect: false, // jangan broadcast "online" 24/7
      syncFullHistory: false, // footprint rendah
      generateHighQualityLinkPreview: false, // hindari fetch tambahan per link
      defaultQueryTimeoutMs: this.cfg.queryTimeoutMs,
      retryRequestDelayMs: 350,
      // Abaikan broadcast/status/newsletter (kurangi proses & interaksi tak perlu).
      shouldIgnoreJid: (jid: string) =>
        isJidBroadcast(jid) || isJidStatusBroadcast(jid) || isJidNewsletter(jid),
      ...(agent ? { agent, fetchAgent: agent } : {}),
    });
    this.sock = sock;

    // Semua handler dibungkus aman: throw/rejection di dalamnya TIDAK boleh menjadi
    // unhandledRejection yang menjatuhkan proses (penting saat nomor dipakai aktif di HP).
    sock.ev.on('creds.update', () => {
      saveCreds().catch((e) => log.warn('saveCreds gagal:', e instanceof Error ? e.message : e));
    });
    sock.ev.on('connection.update', (u) => {
      this.onConnection(u).catch((e) => log.warn('onConnection error:', e instanceof Error ? e.message : e));
    });
    sock.ev.on('messages.upsert', (u) => {
      this.onUpsert(u).catch((e) => log.warn('onUpsert error:', e instanceof Error ? e.message : e));
    });
    sock.ev.on('messages.update', (u) => {
      try {
        this.onUpdate(u);
      } catch (e) {
        log.warn('onUpdate error:', e instanceof Error ? e.message : e);
      }
    });
    sock.ev.on('messages.reaction', (r) => {
      try {
        this.onReaction(r);
      } catch (e) {
        log.warn('onReaction error:', e instanceof Error ? e.message : e);
      }
    });
  }

  /** Minta pairing code 8-karakter (alternatif scan QR) untuk nomor telepon. */
  async requestPairingCode(phoneNumber: string): Promise<string> {
    await this.start();
    const sock = this.ensure();
    if (sock.authState.creds.registered) throw new Error('session sudah login');
    const phone = phoneNumber.replace(/[^0-9]/g, '');
    return sock.requestPairingCode(phone);
  }

  /** Putus koneksi tapi simpan auth (reconnect tanpa QR). */
  async stop(): Promise<void> {
    this.stopping = true;
    try {
      this.sock?.end(undefined);
    } catch {
      /* ignore */
    }
    this.sock = undefined;
    this.readyAt = undefined;
    this.setStatus('disconnected');
  }

  /** Logout: hapus auth, perlu scan QR lagi. */
  async logout(): Promise<void> {
    this.stopping = true;
    try {
      await this.sock?.logout();
    } catch {
      /* ignore */
    }
    this.sock = undefined;
    this.qr = undefined;
    this.phone = undefined;
    this.readyAt = undefined;
    if (existsSync(this.authPath)) rmSync(this.authPath, { recursive: true, force: true });
    this.setStatus('disconnected');
  }

  // ── Event handlers ───────────────────────────────────────────────
  private async onConnection(u: Partial<{ connection: string; lastDisconnect: { error?: unknown }; qr: string }>) {
    const id = this.meta.id;
    if (u.qr) {
      try {
        this.qr = await qrcode.toDataURL(u.qr);
      } catch {
        this.qr = undefined;
      }
      this.setStatus('qr_ready');
      this.bus.emit(id, 'session.qr', { qrCode: this.qr });
    }
    if (u.connection === 'connecting') this.setStatus('authenticating');
    if (u.connection === 'open') {
      this.qr = undefined;
      this.phone = this.sock?.user?.id?.split('@')[0]?.split(':')[0];
      this.pushName = this.sock?.user?.name;
      this.readyAt = Date.now();
      this.reconnectAttempts = 0; // koneksi sukses → reset backoff
      this.setStatus('ready', { phone: this.phone, pushName: this.pushName });
      this.bus.emit(id, 'session.authenticated', { phone: this.phone, pushName: this.pushName });
    }
    if (u.connection === 'close') {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      this.sock = undefined;
      this.readyAt = undefined;
      this.bus.emit(id, 'session.disconnected', { reason: loggedOut ? 'logged_out' : String(code ?? 'unknown') });
      this.setStatus('disconnected', { reason: loggedOut ? 'logged_out' : String(code ?? 'unknown') });
      if (loggedOut) {
        this.reconnectAttempts = 0;
        if (existsSync(this.authPath)) rmSync(this.authPath, { recursive: true, force: true });
        log.warn(`session ${id} logout dari WhatsApp — perlu pairing ulang (scan QR).`);
      } else if (!this.stopping) {
        // Backoff eksponensial + jitter, cap 60s. Terus mencoba (bot harus selalu hidup).
        const delay = Math.min(2000 * 2 ** this.reconnectAttempts, 60_000) + Math.floor(Math.random() * 1000);
        this.reconnectAttempts += 1;
        log.info(`reconnect session ${id} (#${this.reconnectAttempts}) dalam ${Math.round(delay / 1000)}s (alasan ${code ?? '?'})…`);
        setTimeout(() => {
          this.start().catch((e) => log.warn(`reconnect ${id} gagal:`, e instanceof Error ? e.message : e));
        }, delay);
      }
    }
  }

  private async onUpsert({ messages, type }: { messages: WAMessage[]; type: string }) {
    if (type !== 'notify') return;
    for (const msg of messages) {
      // Isolasi per-pesan: satu pesan gagal (mis. gagal didekripsi) tidak menghentikan sisanya.
      try {
        if (!msg.message || !msg.key?.id) continue;
        this.cache(msg);
        const norm = await this.normalize(msg);
        this.touchChat(norm);
        if (!msg.key.fromMe && norm.chatId) this.inboundFrom.add(String(norm.chatId)); // reply-only memory
        this.bus.emit(this.meta.id, msg.key.fromMe ? 'message.sent' : 'message.received', norm);
      } catch (e) {
        log.warn('proses pesan gagal (dilewati):', e instanceof Error ? e.message : e);
      }
    }
  }

  private onUpdate(updates: { key: proto.IMessageKey; update: Partial<proto.IWebMessageInfo> }[]) {
    for (const u of updates) {
      if (u.update?.status === undefined || u.update.status === null) continue;
      // Health: tandai pesan keluar kita yang sudah terkirim (>= delivered).
      if (u.key.fromMe && u.key.id && Number(u.update.status) >= 3) {
        const rec = this.recentSent.find((x) => x.id === u.key.id);
        if (rec) rec.delivered = true;
      }
      this.bus.emit(this.meta.id, 'message.ack', {
        id: u.key.id,
        messageId: u.key.id,
        status: mapStatus(u.update.status),
        ack: u.update.status,
      });
    }
  }

  /** Catat pesan keluar untuk pemantauan kesehatan kirim. */
  private trackSent(id?: string | null) {
    if (!id || !this.cfg.healthAutoPause) return;
    this.recentSent.push({ id, delivered: false });
    if (this.recentSent.length < 40) return;
    if (this.recentSent.length > 60) this.recentSent.shift();
    // Bila 40+ pesan keluar terakhir TIDAK ada satupun yang terkirim → kemungkinan
    // diblokir/flag oleh WhatsApp. Pause sementara agar tidak memperburuk.
    const window = this.recentSent.slice(-40);
    if (!this.healthPaused && window.every((x) => !x.delivered)) {
      this.healthPaused = true;
      this.limiter.pause();
      log.error(
        `⚠️ session ${this.meta.id}: 40 pesan keluar terakhir tidak terkirim — kemungkinan diblokir. ` +
          `Pengiriman DI-PAUSE 15 menit. Periksa akun/IP.`,
      );
      this.bus.emit(this.meta.id, 'session.status', { status: this.status, health: 'send_paused' });
      setTimeout(() => {
        this.healthPaused = false;
        this.recentSent.length = 0;
        this.limiter.resume();
        log.info(`session ${this.meta.id}: pengiriman dilanjutkan (health resume).`);
      }, 15 * 60 * 1000);
    }
  }

  /** Guard reply-only: blokir kirim proaktif ke DM yang belum pernah menghubungi bot. */
  private assertAllowed(neutralChatId: string) {
    if (!this.cfg.sendOnlyKnown) return;
    if (neutralChatId.endsWith('@g.us')) return; // grup: selalu boleh (bot hanya jawab saat di-mention)
    if (this.inboundFrom.has(neutralChatId)) return;
    throw new HttpError(
      403,
      `kirim diblokir (SEND_ONLY_KNOWN): '${neutralChatId}' belum pernah menghubungi bot.`,
    );
  }

  private onReaction(reactions: { key: proto.IMessageKey; reaction: proto.IReaction }[]) {
    for (const r of reactions) {
      this.bus.emit(this.meta.id, 'message.reaction', {
        messageId: r.key?.id,
        chatId: toNeutral(r.key?.remoteJid),
        reaction: r.reaction?.text || '',
        senderId: toNeutral(r.reaction?.key?.participant || r.key?.participant || r.key?.remoteJid),
      });
    }
  }

  private cache(msg: WAMessage) {
    this.recent.set(msg.key.id as string, msg);
    if (this.recent.size > 1000) {
      const first = this.recent.keys().next().value;
      if (first) this.recent.delete(first);
    }
  }

  private touchChat(norm: Record<string, unknown>) {
    const id = String(norm.chatId);
    this.chats.set(id, {
      id,
      name: (norm.pushName as string) || this.chats.get(id)?.name,
      lastMessage: norm.body as string,
      timestamp: Number(norm.timestamp) || 0,
    });
  }

  // Baileys WAMessage → IncomingMessage netral (shape yang dipakai core).
  private async normalize(msg: WAMessage): Promise<Record<string, unknown>> {
    const remoteJid = msg.key.remoteJid || '';
    const isGroup = remoteJid.endsWith('@g.us');
    const fromMe = !!msg.key.fromMe;
    const chatId = toNeutral(remoteJid);
    const ctx = getContextInfo(msg.message);
    const author = msg.key.participant ? toNeutral(msg.key.participant) : fromMe ? this.me() : chatId;

    // Apakah bot di-mention ATAU pesan ini me-reply pesan bot? (untuk gating di grup)
    const self = this.selfJids();
    const mentioned = (ctx?.mentionedJid || []) as string[];
    const mentionsMe =
      self.length > 0 &&
      (mentioned.some((j) => self.includes(jidNormalizedUser(j))) ||
        (ctx?.participant ? self.includes(jidNormalizedUser(ctx.participant)) : false));

    // Bersihkan token mention bot dari body agar command tetap ter-parse: "@bot /help" → "/help".
    let body = getText(msg.message);
    if (mentionsMe) {
      for (const j of self) {
        const num = j.split('@')[0];
        body = body.replace(new RegExp('@' + num + '\\s*', 'g'), '');
      }
      body = body.replace(/\s+/g, ' ').trim();
    }

    const out: Record<string, unknown> = {
      id: msg.key.id,
      from: chatId,
      to: fromMe ? chatId : this.me(),
      chatId,
      author,
      body,
      type: getType(msg.message),
      timestamp: Number(msg.messageTimestamp) || 0,
      fromMe,
      isGroup,
      mentionsMe,
      selectedId: getSelectedId(msg.message),
      pushName: msg.pushName ?? undefined,
      mentionedIds: mentioned.map((j) => toNeutral(j)),
    };

    if (ctx?.quotedMessage && ctx.stanzaId) {
      out.quotedMessage = { id: ctx.stanzaId, body: getText(ctx.quotedMessage) };
    }

    const c = getContent(msg.message);
    if (c?.locationMessage) {
      out.location = {
        latitude: c.locationMessage.degreesLatitude,
        longitude: c.locationMessage.degreesLongitude,
        description: c.locationMessage.name || undefined,
      };
    }

    if (this.cfg.downloadMedia && ['image', 'video', 'audio', 'voice', 'document', 'sticker'].includes(out.type as string)) {
      try {
        const buf = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
        const mimeHolder =
          c?.imageMessage || c?.videoMessage || c?.audioMessage || c?.documentMessage || c?.stickerMessage;
        out.media = {
          mimetype: (mimeHolder as { mimetype?: string })?.mimetype || 'application/octet-stream',
          filename: c?.documentMessage?.fileName || undefined,
          data: buf.toString('base64'),
        };
      } catch {
        out.media = { omitted: true };
      }
    }

    return out;
  }

  // ── Aksi (dipakai REST) ──────────────────────────────────────────
  private res(r?: WAMessage | null): MessageResult {
    this.trackSent(r?.key?.id);
    return { messageId: (r?.key?.id as string) || '', timestamp: Number(r?.messageTimestamp) || Math.floor(Date.now() / 1000) };
  }

  async sendText(chatId: string, text: string): Promise<MessageResult> {
    this.assertAllowed(chatId);
    const jid = toWa(chatId);
    return this.limiter.schedule(jid, async () => {
      await this.humanize(jid, text);
      return this.res(await this.ensure().sendMessage(jid, { text }));
    });
  }

  async reply(chatId: string, quotedMessageId: string, text: string): Promise<MessageResult> {
    this.assertAllowed(chatId);
    const jid = toWa(chatId);
    const quoted = this.recent.get(quotedMessageId);
    return this.limiter.schedule(jid, async () => {
      await this.humanize(jid, text, quoted?.key ?? undefined);
      return this.res(await this.ensure().sendMessage(jid, { text }, quoted ? { quoted } : {}));
    });
  }

  async react(chatId: string, messageId: string, emoji: string): Promise<void> {
    this.assertAllowed(chatId);
    const jid = toWa(chatId);
    const stored = this.recent.get(messageId);
    const key = stored?.key ?? { remoteJid: jid, id: messageId, fromMe: false };
    // Reaksi tetap dipacu rate limiter, tapi tanpa simulasi mengetik.
    await this.limiter.schedule(jid, () => this.ensure().sendMessage(jid, { react: { text: emoji, key } }));
  }

  async sendMedia(chatId: string, media: MediaInput, kind: MediaKind): Promise<MessageResult> {
    this.assertAllowed(chatId);
    const buf = await toBuffer(media);
    const jid = toWa(chatId);
    let content: Record<string, unknown>;
    switch (kind) {
      case 'image': content = { image: buf, caption: media.caption }; break;
      case 'video': content = { video: buf, caption: media.caption }; break;
      case 'audio': content = { audio: buf, mimetype: media.mimetype || 'audio/mp4' }; break;
      case 'sticker': content = { sticker: buf }; break;
      case 'document':
      default:
        content = {
          document: buf,
          mimetype: media.mimetype || 'application/octet-stream',
          fileName: media.filename || 'file',
          caption: media.caption,
        };
    }
    return this.limiter.schedule(jid, async () => {
      await this.humanize(jid, media.caption || '');
      return this.res(await this.ensure().sendMessage(jid, content as Parameters<WASocket['sendMessage']>[1]));
    });
  }

  async sendLocation(
    chatId: string,
    loc: { latitude: number; longitude: number; description?: string },
  ): Promise<MessageResult> {
    this.assertAllowed(chatId);
    const jid = toWa(chatId);
    return this.limiter.schedule(jid, async () => {
      await this.humanize(jid, loc.description || '');
      return this.res(
        await this.ensure().sendMessage(jid, {
          location: { degreesLatitude: loc.latitude, degreesLongitude: loc.longitude },
        }),
      );
    });
  }

  async forward(_fromChatId: string, toChatId: string, messageId: string): Promise<MessageResult> {
    this.assertAllowed(toChatId);
    const msg = this.recent.get(messageId);
    if (!msg) throw new Error('pesan tidak ada di cache untuk diteruskan');
    const jid = toWa(toChatId);
    return this.limiter.schedule(jid, async () => this.res(await this.ensure().sendMessage(jid, { forward: msg })));
  }

  async getChats(limit = 1000): Promise<unknown[]> {
    return [...this.chats.values()]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit)
      .map((c) => ({ id: c.id, name: c.name, isGroup: c.id.endsWith('@g.us'), timestamp: c.timestamp, lastMessage: c.lastMessage }));
  }

  async sendChatState(chatId: string, state: 'typing' | 'recording' | 'paused'): Promise<void> {
    const presence = state === 'typing' ? 'composing' : state === 'recording' ? 'recording' : 'paused';
    await this.ensure().sendPresenceUpdate(presence, toWa(chatId));
  }

  /**
   * Kirim pesan interaktif (list / buttons / cta).
   *
   * KUNCI render: WhatsApp TIDAK akan menampilkan tombol native_flow tanpa node biner
   * `biz`/`interactive`/`native_flow` (dan `bot`/`biz_bot` untuk chat 1:1). Tanpa ini
   * pesan ter-ACK tapi tombolnya silently di-drop. Itu sebab sebelumnya "tidak terkirim".
   */
  async sendInteractive(chatId: string, payload: InteractivePayload): Promise<MessageResult> {
    this.assertAllowed(chatId);
    const jid = toWa(chatId);
    return this.limiter.schedule(jid, async () => {
      await this.humanize(jid, payload.text || '');
      return this.relayInteractive(jid, payload);
    });
  }

  private async relayInteractive(jid: string, payload: InteractivePayload): Promise<MessageResult> {
    const sock = this.ensure();
    const userJid = sock.user?.id || '';
    const content = buildInteractiveContent(payload);
    const waMsg = generateWAMessageFromContent(jid, content, {
      userJid,
      messageId: generateMessageIDV2(userJid),
    });

    const additionalNodes: BinaryNode[] = [
      {
        tag: 'biz',
        attrs: {},
        content: [
          {
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
          },
        ],
      },
    ];
    // Chat pribadi (bukan grup) butuh node bot agar interaktif ter-render.
    if (!isJidGroup(jid)) additionalNodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });

    await sock.relayMessage(jid, waMsg.message!, { messageId: waMsg.key.id!, additionalNodes });
    this.trackSent(waMsg.key.id);
    return { messageId: waMsg.key.id || '', timestamp: Math.floor(Date.now() / 1000) };
  }
}

// ─────────────────────────────────────────────────────────────────────
// Mengelola banyak session + persistensi daftar session.
// ─────────────────────────────────────────────────────────────────────
export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly storeFile: string;

  constructor(
    private readonly cfg: Config,
    private readonly bus: EventBus,
  ) {
    mkdirSync(cfg.dataDir, { recursive: true });
    mkdirSync(cfg.authDir, { recursive: true });
    this.storeFile = join(cfg.dataDir, 'sessions.json');
  }

  async boot(): Promise<void> {
    for (const meta of this.readStore()) {
      const session = new Session(meta, this.cfg, this.bus);
      this.sessions.set(meta.id, session);
      if (this.cfg.restoreSessions) {
        log.info(`restore session '${meta.name}' (${meta.id})`);
        await session.start().catch((e) => log.warn(`restore ${meta.id} gagal:`, e instanceof Error ? e.message : e));
      }
    }
  }

  private readStore(): SessionMeta[] {
    if (!existsSync(this.storeFile)) return [];
    try {
      return JSON.parse(readFileSync(this.storeFile, 'utf-8')) as SessionMeta[];
    } catch {
      return [];
    }
  }
  private writeStore() {
    writeFileSync(this.storeFile, JSON.stringify([...this.sessions.values()].map((s) => s.meta), null, 2));
  }

  list() {
    return [...this.sessions.values()].map((s) => this.view(s));
  }
  view(s: Session) {
    return {
      id: s.meta.id,
      name: s.meta.name,
      status: s.status,
      phone: s.phone,
      pushName: s.pushName,
      createdAt: s.meta.createdAt,
      readyAt: s.readyAt,
    };
  }
  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new HttpError(404, `session '${id}' tidak ditemukan`);
    return s;
  }
  create(name: string) {
    const existing = [...this.sessions.values()].find((s) => s.meta.name === name);
    if (existing) return this.view(existing);
    const meta: SessionMeta = { id: randomUUID(), name, createdAt: Date.now() };
    const session = new Session(meta, this.cfg, this.bus);
    this.sessions.set(meta.id, session);
    this.writeStore();
    return this.view(session);
  }
  async start(id: string) {
    await this.get(id).start();
    return this.view(this.get(id));
  }
  async stop(id: string) {
    await this.get(id).stop();
    return this.view(this.get(id));
  }
  async logout(id: string) {
    await this.get(id).logout();
    return this.view(this.get(id));
  }
  async remove(id: string) {
    await this.get(id).logout().catch(() => {});
    this.sessions.delete(id);
    this.writeStore();
  }
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
