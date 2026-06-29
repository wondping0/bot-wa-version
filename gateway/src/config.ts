// Konfigurasi gateway dari environment. Lean & single-tenant: satu API key.

import { resolve } from 'node:path';

function int(v: string | undefined, def: number): number {
  const n = v ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : def;
}
function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export interface Config {
  port: number;
  apiKey: string;
  dataDir: string;
  /** Folder auth Baileys (multi-file), satu sub-folder per session. */
  authDir: string;
  /** Unduh media masuk (base64) dan sertakan di event. */
  downloadMedia: boolean;
  /** Start ulang otomatis session yang tersimpan saat boot. */
  restoreSessions: boolean;

  // ── Keamanan / anti-deteksi ──────────────────────────────────────
  /** Identitas perangkat (slot OS + nama) — realistis & STABIL antar reconnect. */
  browserOs: string;
  browserName: string;
  /** Timeout query Baileys (ms). */
  queryTimeoutMs: number;
  /** Simulasi perilaku manusia (baca → mengetik → jeda) sebelum kirim. */
  humanize: boolean;
  /** Proxy untuk koneksi WA (http(s):// atau socks://). Kosong = tanpa proxy. */
  proxyUrl: string;
  /** Reply-only: blokir kirim ke DM yang belum pernah menghubungi bot. */
  sendOnlyKnown: boolean;
  /** Auto-pause pengiriman bila pengiriman keluar berhenti terkirim (tanda diblokir). */
  healthAutoPause: boolean;
  /** Rate limit pengiriman. */
  rl: {
    maxPerMinute: number;
    minGapMs: number;
    maxGapMs: number;
    perRecipientCooldownMs: number;
    maxPerDay: number;
  };
}

export function loadConfig(): Config {
  const apiKey = process.env.API_KEY || process.env.API_MASTER_KEY || '';
  if (!apiKey) throw new Error('API_KEY belum di-set (lihat .env / docker-compose).');

  const dataDir = resolve(process.env.DATA_DIR || './data');
  return {
    port: int(process.env.PORT, 2785),
    apiKey,
    dataDir,
    authDir: resolve(dataDir, 'baileys_auth'),
    downloadMedia: bool(process.env.DOWNLOAD_MEDIA, true),
    restoreSessions: bool(process.env.RESTORE_SESSIONS, true),

    browserOs: process.env.WA_BROWSER_OS || 'macOS',
    browserName: process.env.WA_BROWSER_NAME || 'Desktop',
    queryTimeoutMs: int(process.env.WA_QUERY_TIMEOUT_MS, 60_000),
    humanize: bool(process.env.HUMANIZE_ENABLED, true),
    proxyUrl: process.env.WA_PROXY || '',
    sendOnlyKnown: bool(process.env.WA_SEND_ONLY_KNOWN, false),
    healthAutoPause: bool(process.env.WA_HEALTH_AUTOPAUSE, true),
    rl: {
      maxPerMinute: int(process.env.RL_MAX_PER_MINUTE, 10),
      minGapMs: int(process.env.RL_MIN_GAP_MS, 1000),
      maxGapMs: int(process.env.RL_MAX_GAP_MS, 3000),
      perRecipientCooldownMs: int(process.env.RL_RECIPIENT_COOLDOWN_MS, 3000),
      maxPerDay: int(process.env.RL_MAX_PER_DAY, 1000),
    },
  };
}
