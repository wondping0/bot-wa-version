// Logger berjenjang ringan (tanpa dependency).

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = ORDER[(process.env.LOG_LEVEL || 'info').toLowerCase() as Level] ?? ORDER.info;

function emit(level: Level, scope: string, args: unknown[]) {
  if (ORDER[level] < threshold) return;
  const prefix = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}]`;
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(prefix, ...args);
}

export interface Logger {
  debug(...a: unknown[]): void;
  info(...a: unknown[]): void;
  warn(...a: unknown[]): void;
  error(...a: unknown[]): void;
  child(scope: string): Logger;
}

function make(scope: string): Logger {
  return {
    debug: (...a) => emit('debug', scope, a),
    info: (...a) => emit('info', scope, a),
    warn: (...a) => emit('warn', scope, a),
    error: (...a) => emit('error', scope, a),
    child: (s) => make(`${scope}:${s}`),
  };
}

export const logger = make('gateway');
