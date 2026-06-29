// Contoh mendengarkan event NON-pesan dari gateway (reaksi, ack pengiriman, status
// session). Untuk event ini ctx.message kosong; pakai ctx.data (payload mentah).
//
// Semuanya di-comment agar tidak berisik secara default — buka yang kamu butuhkan.

import { bot } from '../src/bot';

// Ketika seseorang memberi reaksi pada pesan:
// bot.on('message.reaction', (ctx) => {
//   console.log('reaksi:', ctx.data); // { messageId, chatId, reaction, senderId }
// });

// Ketika status pengiriman pesan keluar berubah (sent → delivered → read):
// bot.on('message.ack', (ctx) => {
//   console.log('ack:', ctx.data); // { id, messageId, status, ack }
// });

// Ketika session terautentikasi (siap dipakai):
bot.on('session.authenticated', (ctx) => {
  console.log(`✅ Session ${ctx.sessionId} terautentikasi:`, ctx.data);
});

// Ketika session terputus:
bot.on('session.disconnected', (ctx) => {
  console.log(`⚠️  Session ${ctx.sessionId} terputus:`, ctx.data);
});
