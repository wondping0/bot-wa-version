// Menu WhatsApp — pengganti /command ala Telegram.
//
// Alur:
//   • Buka menu: ketik "/start" (di DM juga via sapaan "menu/halo/hi/p/…").
//     Di GRUP, gate mention (rule 20) memastikan bot hanya merespons saat di-tag,
//     jadi polanya: "@botwolf /start" → menu muncul.
//   • Pilih opsi: balas ANGKA atau NAMA opsi (mis. "1" atau "ping").
//
// Mode pengiriman menu:
//   - Default = TEKS bernomor (andal, selalu sampai di semua akun WhatsApp).
//   - Set MENU_INTERACTIVE=true untuk mencoba list/tombol interaktif (native flow).
//     Catatan: interactive message SERING tidak ter-render / di-drop WhatsApp di akun
//     pribadi — karena itu defaultnya teks. Bila gagal, otomatis fallback ke teks.
//
// Menambah menu = cukup tambah item di array MENU.

import { bot, type BotContext } from '../src/bot';
import { logger } from '../src/logger';

const log = logger.child('menu');
const USE_INTERACTIVE = (process.env.MENU_INTERACTIVE ?? 'false').toLowerCase() === 'true';

/** Identitas singkat pengirim untuk log interaksi (bukan isi pesan privat). */
const who = (ctx: BotContext) => `${ctx.author || ctx.from}${ctx.isGroup ? ` @grup ${ctx.chatId}` : ''}`;

interface MenuItem {
  id: string;
  emoji: string;
  label: string;
  desc: string;
  run: (ctx: BotContext) => Promise<unknown> | unknown;
}

const MENU: MenuItem[] = [
  { id: 'ping', emoji: '🏓', label: 'Ping', desc: 'Cek bot hidup', run: (ctx) => ctx.reply('pong 🏓') },
  {
    id: 'help',
    emoji: '❓',
    label: 'Bantuan',
    desc: 'Cara pakai bot',
    run: (ctx) =>
      ctx.reply(
        '*botwolf* 🐺\n' +
          'Buka menu dengan */start* (di grup: tag bot dulu), lalu balas *angka* atau *nama* opsi.',
      ),
  },
  {
    id: 'info',
    emoji: '🆔',
    label: 'Info Chat',
    desc: 'chatId & pengirim',
    run: (ctx) =>
      ctx.reply(
        [
          `chatId : ${ctx.chatId}`,
          ctx.isGroup ? `author : ${ctx.author}` : `from   : ${ctx.from}`,
          `isGroup: ${ctx.isGroup}`,
        ].join('\n'),
      ),
  },
  {
    id: 'time',
    emoji: '🕒',
    label: 'Jam Server',
    desc: 'Waktu sekarang',
    run: (ctx) => ctx.reply('🕒 ' + new Date().toLocaleString('id-ID')),
  },
];

function menuText(): string {
  const lines = MENU.map((m, i) => `${i + 1}. ${m.emoji} ${m.label} — ${m.desc}`);
  return '*Menu botwolf* 🐺\nBalas *angka* atau *nama* opsi:\n\n' + lines.join('\n');
}

async function showMenu(ctx: BotContext) {
  log.info(`buka menu — ${who(ctx)}`); // logging interaksi (bukan isi chat privat)

  // 1) MENU TEKS dulu — plain text, terbaca di SEMUA klien (HP, Web, Desktop).
  await ctx.reply(menuText());

  // 2) Lalu TOMBOL interaktif (opsional). Hanya ter-render & bisa di-tap di HP;
  //    di WhatsApp Web/Desktop tampil "couldn't load" (batasan WA untuk akun pribadi),
  //    tapi menu teks di atas tetap terbaca → di Web cukup balas angka.
  if (USE_INTERACTIVE) {
    try {
      const rows = MENU.map((m) => ({ id: m.id, title: `${m.emoji} ${m.label}`, description: m.desc }));
      await ctx.sendList('👇 Di HP, tap salah satu opsi:', {
        title: 'Menu botwolf',
        buttonText: '📋 Buka Menu',
        footer: 'botwolf',
        rows,
      });
    } catch {
      /* interaktif gagal → menu teks sudah terkirim, abaikan */
    }
  }
}

// ── Trigger menu ──
bot.command('start', showMenu); // "/start" — di grup butuh mention (rule 20)
bot.hears(/^(menu|mulai|hi|halo|hello|assalamualaikum|p)$/i, (ctx) => {
  if (!ctx.isGroup) return showMenu(ctx); // sapaan di DM saja
});

// ── Routing pilihan: balas angka/nama opsi (atau tap interaktif → selectedId) ──
function resolve(ctx: BotContext): MenuItem | undefined {
  if (ctx.selectedId) {
    const byId = MENU.find((m) => m.id === ctx.selectedId);
    if (byId) return byId;
  }
  const t = (ctx.text || '').trim().toLowerCase();
  if (!t) return undefined;
  const n = parseInt(t, 10);
  if (Number.isInteger(n) && n >= 1 && n <= MENU.length) return MENU[n - 1];
  return MENU.find((m) => m.id === t || m.label.toLowerCase() === t);
}

bot.on('message', async (ctx) => {
  const item = resolve(ctx);
  if (!item) return; // bukan interaksi menu → tidak di-log, tidak diproses
  ctx.stop();
  log.info(`pilih "${item.id}"${ctx.selectedId ? ' (tap)' : ''} — ${who(ctx)}`);
  await item.run(ctx);
});
