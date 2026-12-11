/** `npm run db:local` — run the PGlite database on the port from DATABASE_URL. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalDb } from './local-db';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dataDir = path.resolve(root, process.env.LOCAL_DB_DIR ?? '.pglite');

let port = 5432;
try {
  port = Number(new URL(process.env.DATABASE_URL ?? '').port) || 5432;
} catch {
  /* fall back to 5432 */
}

const db = await startLocalDb({ dataDir, port });
console.log(`[db:local] PGlite + pgvector listening on 127.0.0.1:${db.port}`);
console.log(`[db:local] data directory: ${dataDir}`);
console.log('[db:local] leave this running, then: npm run db:migrate && npm run dev');

const shutdown = async () => {
  console.log('\n[db:local] shutting down…');
  await db.stop().catch(() => undefined);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
