// Auto-loader rule. Memuat semua file di core/rules secara rekursif, urut nama
// (00-*, 10-*, … lebih dulu) sehingga middleware bisa diberi nomor agar jalan duluan.
//
// Menambah rule = cukup taruh file baru di rules/. Tidak ada wiring terpusat,
// tidak ada manifest, tidak ada klik dashboard.

import { readdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { logger } from './logger';

const log = logger.child('loader');

const DEFAULT_RULES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../rules');

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (/\.(ts|js|mjs)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

export async function loadRules(dir: string = DEFAULT_RULES_DIR): Promise<number> {
  if (!existsSync(dir)) {
    log.warn(`Folder rules tidak ditemukan: ${dir}`);
    return 0;
  }
  // Urut berdasarkan path relatif agar prefix angka menentukan urutan registrasi.
  const files = collectFiles(dir).sort((a, b) => a.localeCompare(b));
  let loaded = 0;
  for (const file of files) {
    try {
      // pathToFileURL penting di Windows agar import absolut valid.
      await import(pathToFileURL(file).href);
      log.debug(`rule dimuat: ${file.slice(dir.length + 1)}`);
      loaded += 1;
    } catch (err) {
      log.error(`Gagal memuat rule ${file}:`, err instanceof Error ? err.stack || err.message : err);
    }
  }
  return loaded;
}
