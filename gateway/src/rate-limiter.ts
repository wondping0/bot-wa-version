// Rate limiter pengiriman pesan (per-session).
//
// Tujuan: mengurangi sinyal "otomatisasi/spam" yang dipakai deteksi WhatsApp.
// Mekanisme: SATU antrian FIFO serial + token bucket per-menit + cooldown per-penerima
// + cap harian. Semua MENUNDA (await giliran), bukan menolak — jadi pesan tetap terkirim
// tapi dipacu manusiawi. Karena humanize (mengetik) berjalan SETELAH gate dan sebelum
// sendMessage, durasi mengetik otomatis ikut mengisi jeda → tidak ada delay ganda.

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
export const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export interface RateLimiterOpts {
  /** Maks pesan per menit (token bucket). */
  maxPerMinute: number;
  /** Jeda minimum (ms) antar dua pengiriman apa pun. */
  minGapMs: number;
  /** Batas atas jitter jeda (ms). */
  maxGapMs: number;
  /** Jeda minimum (ms) ke penerima yang SAMA. */
  perRecipientCooldownMs: number;
  /** Cap pesan per hari (0 = tanpa cap). */
  maxPerDay: number;
}

export class RateLimiter {
  private chain: Promise<unknown> = Promise.resolve();
  private windowStart = Date.now();
  private windowCount = 0;
  private dayStart = Date.now();
  private dayCount = 0;
  private lastSendAt = 0;
  private readonly lastSentTo = new Map<string, number>();
  private paused = false;

  constructor(private readonly o: RateLimiterOpts) {}

  /** Jadwalkan pengiriman: resolve setelah giliran + pacing, lalu jalankan fn(). */
  schedule<T>(jid: string, fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(() => this.gate(jid)).then(fn);
    this.chain = run.catch(() => {}); // jaga rantai tetap hidup walau fn error
    return run;
  }

  private async gate(jid: string): Promise<void> {
    while (this.paused) await sleep(1000);

    // Cap harian (tunggu sampai jendela hari berikutnya).
    this.rollDay();
    if (this.o.maxPerDay > 0 && this.dayCount >= this.o.maxPerDay) {
      await sleep(this.dayStart + 86_400_000 - Date.now());
      this.rollDay();
    }

    // Token bucket per menit.
    this.rollMinute();
    if (this.windowCount >= this.o.maxPerMinute) {
      await sleep(this.windowStart + 60_000 - Date.now());
      this.rollMinute();
    }

    // Cooldown per penerima.
    const sinceRecipient = Date.now() - (this.lastSentTo.get(jid) ?? 0);
    if (sinceRecipient < this.o.perRecipientCooldownMs) {
      await sleep(this.o.perRecipientCooldownMs - sinceRecipient);
    }

    // Jeda global ber-jitter (anti-burst). lastSendAt di-set di akhir gate, sedangkan
    // sendMessage terjadi setelahnya → waktu mengetik ikut terhitung sebagai jeda.
    const gap = rand(this.o.minGapMs, this.o.maxGapMs);
    const sinceGlobal = Date.now() - this.lastSendAt;
    if (sinceGlobal < gap) await sleep(gap - sinceGlobal);

    this.windowCount += 1;
    this.dayCount += 1;
    this.lastSendAt = Date.now();
    this.lastSentTo.set(jid, this.lastSendAt);
  }

  private rollMinute() {
    if (Date.now() - this.windowStart >= 60_000) {
      this.windowStart = Date.now();
      this.windowCount = 0;
    }
  }
  private rollDay() {
    if (Date.now() - this.dayStart >= 86_400_000) {
      this.dayStart = Date.now();
      this.dayCount = 0;
    }
  }

  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
}
