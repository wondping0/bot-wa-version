// Debug logger SEMUA pesan/event — MATI secara default demi PRIVASI.
//
// Akun WhatsApp ini juga dipakai untuk chat pribadi, jadi secara default bot TIDAK
// merekam isi pesan apa pun. Logging interaksi (buka menu, pilih opsi) ada di
// menu.rule.ts. Aktifkan logger lengkap ini HANYA saat debugging:
//   LOG_ALL_MESSAGES=true
//
// (Prefix "00" memastikan, bila aktif, ia jalan paling awal.)

import { bot } from '../src/bot';

const LOG_ALL = (process.env.LOG_ALL_MESSAGES ?? 'false').toLowerCase() === 'true';

if (LOG_ALL) {
  bot.use(async (ctx, next) => {
    if (ctx.message) {
      const who = ctx.author || ctx.from;
      const scope = ctx.isGroup ? 'GRUP' : 'DM';
      console.log(`[ALL][${scope}] ${who} @ ${ctx.chatId}: ${JSON.stringify(ctx.text).slice(0, 120)}`);
    } else {
      console.log(`[ALL][event] ${ctx.event} @ session ${ctx.sessionId}`);
    }
    await next();
  });
}
