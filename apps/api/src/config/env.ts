import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

/** Monorepo root (apps/api/src/config -> ../../../..). */
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

// A single .env at the repo root configures everything. Real env vars win.
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const emptyToUndefined = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const int = (def: number, min = 1, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(def));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(4000, 1, 65535),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    WEB_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:3000')),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    JWT_EXPIRES_IN: z.preprocess(emptyToUndefined, z.string().default('7d')),
    BCRYPT_ROUNDS: int(12, 4, 15),

    AI_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['openai', 'local']).default('openai')),
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: z.preprocess(emptyToUndefined, z.string().default('gpt-4o-mini')),
    OPENAI_EMBEDDING_MODEL: z.preprocess(emptyToUndefined, z.string().default('text-embedding-3-small')),
    OPENAI_TEMPERATURE: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(2).optional()),

    RETRIEVAL_TOP_K: int(5, 1, 20),
    /** If the documents in a chat total at most this many tokens, the model reads them whole instead of top-K chunks. 0 disables. */
    FULL_CONTEXT_TOKENS: int(6000, 0, 60000),
    CHUNK_TOKENS: int(800, 50, 4000),
    CHUNK_OVERLAP_TOKENS: int(100, 0, 1000),

    MAX_FILE_SIZE_MB: int(25, 1, 200),
    STORAGE_DIR: z.preprocess(emptyToUndefined, z.string().default('./storage')),
    INGEST_CONCURRENCY: int(2, 1, 8),
    INGEST_MAX_ATTEMPTS: int(3, 1, 10),
  })
  .superRefine((value, ctx) => {
    if (value.AI_PROVIDER === 'openai' && !value.OPENAI_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAI_API_KEY'],
        message: 'OPENAI_API_KEY is required when AI_PROVIDER=openai (set AI_PROVIDER=local for the offline provider)',
      });
    }
    if (value.CHUNK_OVERLAP_TOKENS >= value.CHUNK_TOKENS) {
      ctx.addIssue({ code: 'custom', path: ['CHUNK_OVERLAP_TOKENS'], message: 'must be smaller than CHUNK_TOKENS' });
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`);
  throw new Error(`Invalid environment configuration:\n${lines.join('\n')}\nSee .env.example.`);
}

export const env = {
  ...parsed.data,
  isProd: parsed.data.NODE_ENV === 'production',
  isTest: parsed.data.NODE_ENV === 'test',
  /** Comma-separated list of allowed browser origins. */
  webOrigins: parsed.data.WEB_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  maxFileSizeBytes: parsed.data.MAX_FILE_SIZE_MB * 1024 * 1024,
  storageDir: path.resolve(ROOT_DIR, parsed.data.STORAGE_DIR),
};

/** pgvector column width — must match the migration (text-embedding-3-small = 1536). */
export const EMBEDDING_DIMENSIONS = 1536;
