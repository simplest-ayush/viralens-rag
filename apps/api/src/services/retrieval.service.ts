import { Prisma, prisma } from '@viral-lens/database';
import { env } from '../config/env';
import { getAiProvider } from './ai/provider';

export interface RetrievedChunk {
  id: string;
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  chunkIndex: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Cosine similarity to the question (null if found by keyword search only). */
  similarity: number | null;
  /** Fused rank score (higher is better). */
  score: number;
}

export interface RetrieveOptions {
  userId: string;
  query: string;
  /** Restrict to these documents. Empty / undefined = all of the user's documents. */
  documentIds?: string[];
  topK?: number;
}

type Row = Omit<RetrievedChunk, 'similarity' | 'score'> & { similarity?: number | null };

const RRF_K = 60;

const SELECT = Prisma.sql`
  c."id", c."documentId", c."versionId", c."chunkIndex", c."content", c."pageStart", c."pageEnd",
  d."name" AS "documentName", v."version" AS "version"`;

/**
 * The security- and correctness-critical predicate shared by every retrieval query:
 *
 *  - c."userId" / d."userId" = $user      -> tenant isolation, enforced in SQL (never post-filtered in JS)
 *  - d."activeVersionId" = c."versionId"  -> only the live version; superseded and
 *                                            still-processing versions are invisible
 *  - v."embeddingModel" = $model          -> never compare vectors from different models
 *
 * Deleted documents have no rows, so they cannot match.
 */
function scope(userId: string, embeddingModel: string, documentIds?: string[]) {
  const documentFilter =
    documentIds && documentIds.length > 0 ? Prisma.sql`AND c."documentId" IN (${Prisma.join(documentIds)})` : Prisma.empty;
  return Prisma.sql`
    FROM "DocumentChunk" c
    JOIN "Document" d ON d."id" = c."documentId"
    JOIN "DocumentVersion" v ON v."id" = c."versionId"
    WHERE c."userId" = ${userId}
      AND d."userId" = ${userId}
      AND d."activeVersionId" = c."versionId"
      AND v."status" = 'READY'
      AND v."embeddingModel" = ${embeddingModel}
      ${documentFilter}`;
}

async function vectorSearch(options: { userId: string; model: string; vector: string; documentIds?: string[]; limit: number }) {
  return prisma.$queryRaw<Row[]>`
    SELECT ${SELECT}, 1 - (c."embedding" <=> ${options.vector}::vector) AS "similarity"
    ${scope(options.userId, options.model, options.documentIds)}
      AND c."embedding" IS NOT NULL
    ORDER BY c."embedding" <=> ${options.vector}::vector
    LIMIT ${options.limit}`;
}

/** OR-query of the question's words; only [a-z0-9] survives, and it is still passed as a bound parameter. */
function toTsQuery(query: string): string | null {
  const words = [...new Set(query.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])].slice(0, 32);
  return words.length > 0 ? words.join(' | ') : null;
}

async function keywordSearch(options: { userId: string; model: string; query: string; documentIds?: string[]; limit: number }) {
  const tsQuery = toTsQuery(options.query);
  if (!tsQuery) return [];
  return prisma.$queryRaw<Row[]>`
    SELECT ${SELECT}
    ${scope(options.userId, options.model, options.documentIds)}
      AND c."tsv" @@ to_tsquery('english', ${tsQuery})
    ORDER BY ts_rank_cd(c."tsv", to_tsquery('english', ${tsQuery})) DESC
    LIMIT ${options.limit}`;
}

/**
 * Identifier-like tokens in the question: they contain a digit and are at least 3 chars
 * (SKU-0457, INV-2024-117, 4.2.1, $1,204.50). Full-text search tokenises these badly
 * ("SKU-0457" becomes "sku" + "-0457") and embeddings barely separate near-identical
 * table rows, so they are matched as literal substrings instead.
 */
export function identifierTokens(query: string): string[] {
  const found = query.match(/[A-Za-z0-9$][A-Za-z0-9$_.,/-]*[A-Za-z0-9]/g) ?? [];
  const tokens = found.filter((token) => /\d/.test(token) && token.length >= 3).map((token) => token.toLowerCase());
  return [...new Set(tokens)].slice(0, 8);
}

const likeEscape = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

/** Chunks containing the question's identifier tokens verbatim, best (most tokens matched) first. */
async function exactSearch(options: { userId: string; model: string; query: string; documentIds?: string[]; limit: number }) {
  const tokens = identifierTokens(options.query);
  if (tokens.length === 0) return [];
  const patterns = tokens.map((token) => '%' + likeEscape(token) + '%');
  const hits = Prisma.join(patterns.map((pattern) => Prisma.sql`(c."content" ILIKE ${pattern})::int`), ' + ');
  return prisma.$queryRaw<Row[]>`
    SELECT ${SELECT}
    ${scope(options.userId, options.model, options.documentIds)}
      AND c."content" ILIKE ANY(${patterns}::text[])
    ORDER BY (${hits}) DESC, c."chunkIndex"
    LIMIT ${options.limit}`;
}

/**
 * Small document sets do not need retrieval: when everything in scope fits in
 * `maxTokens`, return ALL of it (in document and page order) so the model can
 * answer from the whole text. Top-K over a handful of near-identical short chunks
 * (slide decks, one-page memos) is a lottery; reading it all is cheaper than a miss.
 * Same security scope as search. Returns null when the set is too big (use `retrieve`).
 */
export async function loadWholeIfSmall(options: { userId: string; documentIds?: string[]; maxTokens: number }): Promise<RetrievedChunk[] | null> {
  if (options.maxTokens <= 0 || !options.documentIds?.length) return null;
  const ai = getAiProvider();
  const scoped = scope(options.userId, ai.embeddingModel, options.documentIds);

  const [totals] = await prisma.$queryRaw<{ total: number; n: number }[]>`
    SELECT COALESCE(SUM(c."tokenCount"), 0)::int AS "total", count(*)::int AS "n" ${scoped}`;
  if (!totals || totals.n === 0 || totals.total > options.maxTokens) return null;

  const rows = await prisma.$queryRaw<Row[]>`
    SELECT ${SELECT} ${scoped}
    ORDER BY d."name", c."chunkIndex"`;
  return rows.map((row) => ({ ...row, similarity: null, score: 0 }));
}

/**
 * Hybrid retrieval: pgvector cosine search + Postgres full-text search, merged
 * with Reciprocal Rank Fusion. Vector search finds paraphrases; keyword search
 * rescues exact terms (names, clause numbers, amounts) that embeddings blur.
 */
export async function retrieve(options: RetrieveOptions): Promise<RetrievedChunk[]> {
  const topK = options.topK ?? env.RETRIEVAL_TOP_K;
  const ai = getAiProvider();
  const documentIds = options.documentIds?.length ? options.documentIds : undefined;

  const [embedding] = await ai.embed([options.query]);
  if (!embedding) return [];
  const vector = `[${embedding.join(',')}]`;
  const base = { userId: options.userId, model: ai.embeddingModel, documentIds };
  const candidates = topK * 4;

  const [byVector, byKeyword, byExact] = await Promise.all([
    vectorSearch({ ...base, vector, limit: candidates }),
    keywordSearch({ ...base, query: options.query, limit: candidates }),
    exactSearch({ ...base, query: options.query, limit: candidates }),
  ]);

  const fused = new Map<string, RetrievedChunk>();
  const add = (rows: Row[], weight = 1) => {
    rows.forEach((row, rank) => {
      const existing = fused.get(row.id);
      const similarity = row.similarity === undefined || row.similarity === null ? null : Number(row.similarity);
      if (existing) {
        existing.score += weight / (RRF_K + rank + 1);
        existing.similarity ??= similarity;
      } else {
        fused.set(row.id, { ...row, similarity, score: weight / (RRF_K + rank + 1) });
      }
    });
  };
  add(byVector);
  add(byKeyword);
  // A literal identifier match is the strongest signal there is.
  add(byExact, 2);

  const results = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, topK);

  // "Compare these two documents": make sure every explicitly selected document is
  // represented, instead of letting one document take all top-K slots.
  if (documentIds && documentIds.length > 1 && documentIds.length <= topK) {
    for (const documentId of documentIds) {
      if (results.some((chunk) => chunk.documentId === documentId)) continue;
      const [best] = await vectorSearch({ ...base, vector, documentIds: [documentId], limit: 1 });
      if (!best) continue;
      const chunk: RetrievedChunk = { ...best, similarity: best.similarity == null ? null : Number(best.similarity), score: 0 };
      if (results.length >= topK) {
        const counts = new Map<string, number>();
        for (const item of results) counts.set(item.documentId, (counts.get(item.documentId) ?? 0) + 1);
        const victim = results.findLastIndex((item) => (counts.get(item.documentId) ?? 0) > 1);
        if (victim === -1) continue;
        results.splice(victim, 1);
      }
      results.push(chunk);
    }
  }

  return results;
}
