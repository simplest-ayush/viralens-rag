import { exec } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startLocalDb } from '@viral-lens/database/local';

const run = promisify(exec);

/**
 * Integration tests run against a REAL PostgreSQL engine with the REAL pgvector
 * extension (PGlite, in-memory) and the REAL migration.
 * Only the model vendor is swapped for the deterministic local provider.
 */
export default async function setup() {
  const db = await startLocalDb({});
  const storageDir = await mkdtemp(path.join(tmpdir(), 'viral-lens-test-'));

  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = db.url;
  process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-test-secret';
  process.env.AI_PROVIDER = 'local';
  process.env.BCRYPT_ROUNDS = '4';
  process.env.STORAGE_DIR = storageDir;
  process.env.WEB_ORIGIN = 'http://localhost:3000';
  process.env.RETRIEVAL_TOP_K = '5';
  process.env.FULL_CONTEXT_TOKENS = '0'; // tests exercise top-K retrieval; full-context mode has its own tests
  // Small chunks so the short fixture documents still split into several chunks (one per page).
  process.env.CHUNK_TOKENS = '120';
  process.env.CHUNK_OVERLAP_TOKENS = '0';
  process.env.INGEST_MAX_ATTEMPTS = '3';

  const databasePackage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packages/database');
  await run('npx prisma migrate deploy', { cwd: databasePackage, env: { ...process.env, DATABASE_URL: db.url } });

  return async () => {
    await db.stop().catch(() => undefined);
    await rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  };
}
