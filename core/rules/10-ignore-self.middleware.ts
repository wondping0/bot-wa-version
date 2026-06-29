// Middleware: abaikan pesan dari diri sendiri (fromMe) agar bot tidak membalas
// pesannya sendiri / membuat loop. Aktif kecuali IGNORE_SELF=false.
//
// Catatan: event message.sent memang berasal dari akun sendiri (fromMe=true);
// dengan middleware ini, rule berbasis pesan tidak akan terpicu olehnya. Bila
// kamu ingin MENGAMATI pesan terkirim, set IGNORE_SELF=false lalu cek ctx.fromMe.

import { bot } from '../src/bot';

const IGNORE_SELF = (process.env.IGNORE_SELF ?? 'true').toLowerCase() !== 'false';

bot.use(async (ctx, next) => {
  if (IGNORE_SELF && ctx.message?.fromMe) {
    ctx.stop();
    return;
  }
  await next();
});
