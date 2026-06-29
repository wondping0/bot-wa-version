// Middleware: di GRUP, bot hanya merespons jika di-tag/mention (atau pesan me-reply
// pesan bot). Di personal chat (DM), bot tetap merespons normal.
//
// Tujuan: ketika bot ikut banyak grup, dia tidak otomatis menjawab tiap orang yang
// mengetik "/help" — harus mention bot dulu, mis: "@botwolf /help".
//
// Prefix "20" → jalan setelah logging (00) & ignore-self (10), sebelum handler.
// Nonaktifkan dengan env GROUP_REQUIRE_MENTION=false bila ingin bot jawab semua di grup.

import { bot } from '../src/bot';

const REQUIRE_MENTION = (process.env.GROUP_REQUIRE_MENTION ?? 'true').toLowerCase() !== 'false';

bot.use(async (ctx, next) => {
  // Balasan tombol/list (selectedId) = jelas ditujukan ke bot → selalu diproses.
  const interactiveReply = !!ctx.message?.selectedId;
  if (REQUIRE_MENTION && ctx.isGroup && ctx.message && !ctx.message.mentionsMe && !interactiveReply) {
    ctx.stop(); // di grup tanpa mention → diam
    return;
  }
  await next();
});
