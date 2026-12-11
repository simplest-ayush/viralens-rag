/**
 * Local database: PGlite (PostgreSQL compiled to WASM, with the real
 * pgvector extension) exposed over the Postgres wire protocol, so Prisma and the
 * API talk to it exactly like a normal Postgres server.
 *
 * Used for local development and the automated test-suite. For a hosted deployment,
 * point DATABASE_URL at any managed Postgres that has the pgvector extension.
 */
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

export interface LocalDbOptions {
  /** Directory to persist data in. Omit for an in-memory database. */
  dataDir?: string;
  /** TCP port. 0 = let the OS pick a free one. */
  port?: number;
  host?: string;
}

export interface LocalDb {
  url: string;
  port: number;
  stop(): Promise<void>;
}

export async function startLocalDb(options: LocalDbOptions = {}): Promise<LocalDb> {
  const host = options.host ?? '127.0.0.1';
  const db = await PGlite.create({ dataDir: options.dataDir, extensions: { vector } });
  const server = new PGLiteSocketServer({ db, host, port: options.port ?? 0, maxConnections: 20 });

  const port = await new Promise<number>((resolve, reject) => {
    server.addEventListener('listening', (event) => {
      const detail = (event as CustomEvent<{ port?: number }>).detail;
      resolve(detail?.port ?? options.port ?? 0);
    });
    server.addEventListener('error', (event) => reject((event as CustomEvent).detail));
    server.start().catch(reject);
  });

  return {
    port,
    // PGlite is ONE Postgres session shared by every socket connection, so clients must behave
    // as if behind a transaction pooler: one connection, no named prepared statements.
    url: `postgresql://postgres:postgres@${host}:${port}/postgres?schema=public&connection_limit=1&pgbouncer=true&sslmode=disable`,
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}
