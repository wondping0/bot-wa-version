// Contoh bot.hears: cocokkan substring (case-insensitive) tanpa harus command.
// Kirim "mantap" di chat mana pun → bot beri reaksi 👍.

import { bot } from '../src/bot';

bot.hears('mantap', async (ctx) => {
  await ctx.react('👍');
});

bot.hears(/terima\s*kasih|makasih/i, async (ctx) => {
  await ctx.react('🙏');
});
