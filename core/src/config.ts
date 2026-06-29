// Konfigurasi core dari environment variable. Semua punya default yang masuk akal
// untuk pemakaian single-tenant self-hosted; hanya GATEWAY_API_KEY yang wajib.

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function int(v: string | undefined, def: number): number {
  const n = v ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : def;
}

export interface Config {
  /** Base URL gateway OpenWA (mis. http://botwolf-gateway:2785). */
  gatewayUrl: string;
  /** API key untuk auth ke gateway (REST + Socket.IO). ADMIN agar bisa subscribe '*'. */
  apiKey: string;
  /** Session yang di-subscribe: '*' = semua session. */
  botSession: string;
  /** Prefix command, mis. '/' → '/start'. */
  commandPrefix: string;
  /** Abaikan pesan dari diri sendiri (fromMe) secara default. */
  ignoreSelf: boolean;
  /** Port HTTP untuk health check. */
  port: number;
  /** Auto buat + start session saat boot jika belum ada. */
  autoCreateSession: boolean;
  /** Nama session yang dibuat otomatis. */
  sessionName: string;
}

export function loadConfig(): Config {
  const apiKey = process.env.GATEWAY_API_KEY || process.env.CORE_API_KEY || '';
  if (!apiKey) {
    throw new Error(
      'GATEWAY_API_KEY belum di-set. Set ke nilai API_MASTER_KEY milik gateway ' +
        '(lihat .env.example).',
    );
  }
  return {
    gatewayUrl: process.env.GATEWAY_URL || 'http://botwolf-gateway:2785',
    apiKey,
    botSession: process.env.BOT_SESSION || '*',
    commandPrefix: process.env.COMMAND_PREFIX || '/',
    ignoreSelf: bool(process.env.IGNORE_SELF, true),
    port: int(process.env.CORE_PORT, 3100),
    autoCreateSession: bool(process.env.BOT_AUTOCREATE_SESSION, true),
    sessionName: process.env.BOT_SESSION_NAME || 'botwolf',
  };
}
