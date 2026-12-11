import { randomUUID } from 'node:crypto';
import { Prisma, prisma } from '@viral-lens/database';
import { env } from '../../config/env';
import { UnprocessableDocumentError } from '../../utils/errors';
import type { FileType } from '../../utils/fileValidation';
import { errorMessage, logger } from '../../utils/logger';
import { getAiProvider } from '../ai/provider';
import { getStorage } from '../storage';
import { chunkDocument } from './chunker';
import { parseDocument } from './parser';

const INSERT_BATCH_SIZE = 40;
const RETRY_BASE_MS = env.isTest ? 20 : 2_000;

export interface ProcessResult {
  /** Set when the attempt failed with a transient error and should be retried. */
  retryInMs?: number;
}

const toVectorLiteral = (embedding: number[]) => `[${embedding.join(',')}]`;

/**
 * Ingest one document version:
 *   stored file -> text + pages -> chunks -> embeddings -> pgvector -> READY.
 *
 * Guarantees:
 *  - Claiming is atomic (UPLOADED -> PROCESSING), so a version is never processed twice concurrently.
 *  - Chunks, the READY status and the switch of the document's active version are
 *    committed in ONE transaction. Retrieval only ever sees a fully indexed version,
 *    and a replacement never mixes with (or prematurely hides) the version it replaces.
 *  - Corrupt/empty documents fail immediately; transient failures (embedding API,
 *    database) are retried with exponential backoff up to INGEST_MAX_ATTEMPTS.
 */
export async function processVersion(versionId: string): Promise<ProcessResult> {
  const claimed = await prisma.documentVersion.updateMany({
    where: { id: versionId, status: 'UPLOADED' },
    data: { status: 'PROCESSING', attempts: { increment: 1 }, error: null },
  });
  if (claimed.count === 0) return {};

  const version = await prisma.documentVersion.findUnique({ where: { id: versionId } });
  if (!version) return {};

  try {
    const buffer = await getStorage().read(version.storageKey);
    const parsed = await parseDocument(buffer, version.fileType as FileType);
    const chunks = chunkDocument(parsed.pages, { maxTokens: env.CHUNK_TOKENS, overlapTokens: env.CHUNK_OVERLAP_TOKENS });
    if (chunks.length === 0) throw new UnprocessableDocumentError('The document contains no text.');

    const ai = getAiProvider();
    const embeddings = await ai.embed(chunks.map((chunk) => chunk.content));
    if (embeddings.length !== chunks.length) throw new Error('Embedding count does not match chunk count');

    await prisma.$transaction(
      async (tx) => {
        // Idempotent on retry: never leave chunks from a half-finished attempt behind.
        await tx.documentChunk.deleteMany({ where: { versionId } });

        for (let start = 0; start < chunks.length; start += INSERT_BATCH_SIZE) {
          const rows = chunks.slice(start, start + INSERT_BATCH_SIZE).map(
            (chunk, offset) => Prisma.sql`(
              ${randomUUID()}, ${version.userId}, ${version.documentId}, ${version.id},
              ${chunk.index}::int, ${chunk.content}, ${chunk.tokenCount}::int,
              ${chunk.pageStart}::int, ${chunk.pageEnd}::int,
              ${toVectorLiteral(embeddings[start + offset]!)}::vector
            )`,
          );
          await tx.$executeRaw`
            INSERT INTO "DocumentChunk"
              ("id", "userId", "documentId", "versionId", "chunkIndex", "content", "tokenCount", "pageStart", "pageEnd", "embedding")
            VALUES ${Prisma.join(rows)}`;
        }

        await tx.documentVersion.update({
          where: { id: versionId },
          data: {
            status: 'READY',
            error: null,
            pageCount: parsed.pageCount,
            chunkCount: chunks.length,
            tokenCount: chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0),
            embeddingModel: ai.embeddingModel,
            metadata: parsed.metadata,
            processedAt: new Date(),
          },
        });

        // Activate — unless a newer version already went live while this one was processing.
        const document = await tx.document.findUnique({
          where: { id: version.documentId },
          select: { activeVersion: { select: { version: true } } },
        });
        if (!document) throw new Error('Document was deleted during processing');
        if (!document.activeVersion || document.activeVersion.version < version.version) {
          await tx.document.update({
            where: { id: version.documentId },
            data: {
              activeVersionId: version.id,
              name: version.originalName,
              fileType: version.fileType,
              mimeType: version.mimeType,
            },
          });
        }
      },
      { timeout: 120_000, maxWait: 30_000 },
    );

    logger.info('Document version ready', { versionId, chunks: chunks.length });
    return {};
  } catch (error) {
    const permanent = error instanceof UnprocessableDocumentError;
    const exhausted = version.attempts >= env.INGEST_MAX_ATTEMPTS;

    if (!permanent && !exhausted) {
      const updated = await prisma.documentVersion.updateMany({
        where: { id: versionId, status: 'PROCESSING' },
        data: { status: 'UPLOADED', error: `Attempt ${version.attempts} failed, retrying…` },
      });
      if (updated.count === 0) return {}; // deleted meanwhile
      logger.warn('Document processing failed, will retry', { versionId, attempt: version.attempts, error: errorMessage(error) });
      return { retryInMs: RETRY_BASE_MS * 2 ** (version.attempts - 1) };
    }

    logger.error('Document processing failed', { versionId, error: errorMessage(error) });
    await prisma.documentVersion.updateMany({
      where: { id: versionId },
      data: {
        status: 'FAILED',
        // Parser messages are written for users; anything else stays in the logs.
        error: permanent ? errorMessage(error) : `Processing failed after ${version.attempts} attempts. Please retry.`,
      },
    });
    return {};
  }
}
