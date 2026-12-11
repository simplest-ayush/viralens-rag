/* Minimal structured logger; silent during tests unless LOG_LEVEL=debug. */
const silent = process.env.NODE_ENV === 'test' && process.env.LOG_LEVEL !== 'debug';

function write(level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) {
  if (silent) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`;
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (meta && Object.keys(meta).length > 0) out(line, JSON.stringify(meta));
  else out(line);
}

export const logger = {
  info: (message: string, meta?: Record<string, unknown>) => write('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => write('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => write('error', message, meta),
};

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
