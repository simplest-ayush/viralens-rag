/**
 * `npm start` — one command that runs the whole app:
 *
 *   1. creates .env on first run (with a generated JWT secret)
 *   2. starts the local Postgres + pgvector database (PGlite) unless one is already reachable
 *   3. applies database migrations
 *   4. builds the web app on first run (or when it is missing)
 *   5. starts the API (:4000) and the web app (:3000)
 *
 * Ctrl+C stops everything. Data persists in ./.pglite and ./storage between runs.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalDb, type LocalDb } from '@viral-lens/database/local';

/** Newest modification time of any source file under a folder (skips build output and dependencies). */
function newestSource(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '.next-prod'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestSource(full) : statSync(full).mtimeMs);
  }
  return newest;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const ENV_FILE = path.join(ROOT, '.env');

const log = (tag: string, message: string) => console.log(`\x1b[2m[${tag}]\x1b[0m ${message}`);
const fail = (message: string): never => {
  console.error(`\n\x1b[31m✖ ${message}\x1b[0m\n`);
  process.exit(1);
};

// ---------------------------------------------------------------- 1. environment
function ensureEnvFile() {
  if (existsSync(ENV_FILE)) return;
  copyFileSync(path.join(ROOT, '.env.example'), ENV_FILE);
  const secret = randomBytes(48).toString('hex');
  writeFileSync(ENV_FILE, readFileSync(ENV_FILE, 'utf8').replace(/^JWT_SECRET=.*$/m, `JWT_SECRET="${secret}"`));
  log('setup', 'Created .env with a fresh JWT_SECRET.');
}

function loadEnv() {
  // Real environment variables win over .env, same as the API itself.
  for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trimStart().startsWith('#')) continue;
    const value = match[2]!.replace(/^(["'])(.*)\1$/, '$2');
    if (process.env[match[1]!] === undefined) process.env[match[1]!] = value;
  }
}

function checkEnv() {
  const provider = process.env.AI_PROVIDER || 'openai';
  if (provider === 'openai' && !process.env.OPENAI_API_KEY) {
    fail('OPENAI_API_KEY is not set.\n  Open .env and set OPENAI_API_KEY=..., or set AI_PROVIDER="local" for the offline demo mode.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) fail('JWT_SECRET in .env must be at least 32 characters.');
  if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set in .env.');
}

// ---------------------------------------------------------------- 2. database
const canConnect = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port, timeout: 1500 });
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('timeout', () => (socket.destroy(), resolve(false)));
    socket.once('error', () => resolve(false));
  });

async function ensureDatabase(): Promise<LocalDb | null> {
  const url = new URL(process.env.DATABASE_URL!);
  const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
  const port = Number(url.port) || 5432;

  if (await canConnect(host, port)) {
    log('db', `Using the database already running at ${host}:${port}.`);
    return null;
  }
  if (host !== '127.0.0.1') fail(`Cannot reach the database at ${host}:${port}. Check DATABASE_URL in .env.`);

  const dataDir = path.resolve(ROOT, process.env.LOCAL_DB_DIR ?? '.pglite');
  log('db', 'Starting local Postgres + pgvector (PGlite)…');
  const db = await startLocalDb({ dataDir, port }).catch((error: Error) => fail(`Could not start the local database: ${error.message}`));
  log('db', `Ready on ${host}:${port} (data: ${path.relative(ROOT, dataDir) || dataDir})`);
  return db;
}

// ---------------------------------------------------------------- child processes
const children = new Set<ChildProcess>();

function run(tag: string, script: string, args: string[], cwd: string, extraEnv: NodeJS.ProcessEnv = {}): ChildProcess {
  const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  const pipe = (stream: NodeJS.ReadableStream | null) =>
    stream?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) log(tag, line);
    });
  pipe(child.stdout);
  pipe(child.stderr);
  child.once('exit', () => children.delete(child));
  return child;
}

const finished = (child: ChildProcess) =>
  new Promise<number>((resolve) => child.once('exit', (code) => resolve(code ?? 1)));

async function waitForHttp(url: string, label: string, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  fail(`${label} did not become ready in time. See the log above.`);
}

// ---------------------------------------------------------------- main
async function main() {
  ensureEnvFile();
  loadEnv();
  checkEnv();

  const apiPort = Number(process.env.PORT) || 4000;
  const webPort = Number(process.env.WEB_PORT) || 3000;
  for (const [name, port] of [['API', apiPort], ['Web', webPort]] as const) {
    if (await canConnect('127.0.0.1', port)) {
      fail(`Port ${port} is already in use, so the ${name} cannot start.\n  Stop whatever is running there (for example another \`npm run dev\`), then run \`npm start\` again.`);
    }
  }

  const db = await ensureDatabase();

  log('db', 'Applying migrations…');
  const prisma = require.resolve('prisma/build/index.js', { paths: [path.join(ROOT, 'packages/database')] });
  const migrate = run('db', prisma, ['migrate', 'deploy'], path.join(ROOT, 'packages/database'));
  if ((await finished(migrate)) !== 0) fail('Database migration failed. See the log above.');

  // Production build goes to its own folder so it never clashes with `npm run dev`.
  const webEnv = { NEXT_DIST_DIR: '.next-prod', NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || `http://localhost:${apiPort}` };
  const webDir = path.join(ROOT, 'apps/web');
  const next = require.resolve('next/dist/bin/next', { paths: [webDir] });
  const buildId = path.join(webDir, '.next-prod', 'BUILD_ID');
  // Build on first run, and again whenever the web source changed since the last build.
  if (!existsSync(buildId) || newestSource(webDir) > statSync(buildId).mtimeMs) {
    log('web', 'Building the web app (about a minute)…');
    if ((await finished(run('web', next, ['build'], webDir, webEnv))) !== 0) fail('The web build failed. See the log above.');
  }

  const tsx = require.resolve('tsx/cli');
  run('api', tsx, ['src/index.ts'], path.join(ROOT, 'apps/api'), { PORT: String(apiPort), WEB_ORIGIN: process.env.WEB_ORIGIN || `http://localhost:${webPort}` });
  run('web', next, ['start', '-p', String(webPort)], webDir, webEnv);

  await Promise.all([waitForHttp(`http://localhost:${apiPort}/api/health`, 'The API'), waitForHttp(`http://localhost:${webPort}/login`, 'The web app')]);
  console.log(`\n\x1b[32m✔ ViralLens is running\x1b[0m  →  \x1b[1mhttp://localhost:${webPort}\x1b[0m   (Ctrl+C to stop)\n`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\nShutting down…');
    for (const child of children) child.kill();
    await db?.stop().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // If either server dies, stop everything instead of leaving a half-working app.
  await Promise.race([...children].map(finished));
  if (!stopping) {
    console.error('\nA server exited unexpectedly. Shutting down.');
    for (const child of children) child.kill();
    await db?.stop().catch(() => undefined);
    process.exit(1);
  }
}

void main();
