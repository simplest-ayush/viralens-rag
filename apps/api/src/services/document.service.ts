import { createHash, randomUUID } from 'node:crypto';
import { Prisma, prisma } from '@viral-lens/database';
import { AppError, badRequest, conflict, notFound } from '../utils/errors';
import { validateUpload } from '../utils/fileValidation';
import { errorMessage, logger } from '../utils/logger';
import { ingestionQueue } from './ingestion/queue';
import { getStorage } from './storage';

export interface IncomingFile {
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}

const documentInclude = {
  activeVersion: true,
  versions: { orderBy: { version: 'desc' }, take: 1 },
  _count: { select: { versions: true } },
} satisfies Prisma.DocumentInclude;

type DocumentWithVersions = Prisma.DocumentGetPayload<{ include: typeof documentInclude }>;

/**
 * API shape of a document.
 *  - `status` describes what the user can chat with: READY as soon as any version is active.
 *  - `pending` describes a newer upload (replacement) that is not live yet or has failed,
 *    while the previous version keeps serving answers.
 */
export function serializeDocument(document: DocumentWithVersions) {
  const active = document.activeVersion;
  const latest = document.versions[0];
  const shown = active ?? latest;
  const pending =
    latest && latest.id !== active?.id && latest.status !== 'READY'
      ? { versionId: latest.id, version: latest.version, status: latest.status, error: latest.error }
      : null;

  return {
    id: document.id,
    name: document.name,
    fileType: document.fileType,
    mimeType: document.mimeType,
    sizeBytes: shown?.sizeBytes ?? 0,
    status: active ? ('READY' as const) : (latest?.status ?? ('FAILED' as const)),
    error: active ? null : (latest?.error ?? null),
    version: shown?.version ?? 1,
    versionCount: document._count.versions,
    activeVersionId: document.activeVersionId,
    pageCount: shown?.pageCount ?? null,
    chunkCount: shown?.chunkCount ?? null,
    pending,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function serializeVersion(version: Prisma.DocumentVersionGetPayload<object>, activeVersionId: string | null) {
  return {
    id: version.id,
    version: version.version,
    originalName: version.originalName,
    fileType: version.fileType,
    sizeBytes: version.sizeBytes,
    status: version.status,
    error: version.error,
    pageCount: version.pageCount,
    chunkCount: version.chunkCount,
    isActive: version.id === activeVersionId,
    createdAt: version.createdAt,
    processedAt: version.processedAt,
  };
}

/** Every lookup is scoped by the owner; someone else's id behaves exactly like a missing one. */
async function findOwnedDocument(userId: string, documentId: string) {
  const document = await prisma.document.findFirst({ where: { id: documentId, userId }, include: documentInclude });
  if (!document) throw notFound('Document');
  return document;
}

function checkFile(file: IncomingFile) {
  const result = validateUpload(file);
  if (!result.ok) throw new AppError(415, 'UNSUPPORTED_FILE', result.reason);
  return result.file;
}

const storageKeyFor = (userId: string, documentId: string, versionId: string, extension: string) =>
  `${userId}/${documentId}/${versionId}${extension}`;

export async function createDocument(userId: string, file: IncomingFile) {
  const valid = checkFile(file);

  // Same name as a document the user already has: this is a new version of it, not a second
  // document. One document, one active version — chats never see old and new copies together.
  const existing = await prisma.document.findFirst({
    where: { userId, name: { equals: valid.safeName, mode: 'insensitive' } },
    include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) {
    const latest = existing.versions[0];
    if (!latest || (latest.status !== 'UPLOADED' && latest.status !== 'PROCESSING')) {
      return replaceDocument(userId, existing.id, file);
    }
  }

  const documentId = randomUUID();
  const versionId = randomUUID();
  const storageKey = storageKeyFor(userId, documentId, versionId, valid.extension);

  await getStorage().save(storageKey, file.buffer);
  try {
    await prisma.document.create({
      data: {
        id: documentId,
        userId,
        name: valid.safeName,
        fileType: valid.type,
        mimeType: valid.mimeType,
        versions: {
          create: {
            id: versionId,
            userId,
            version: 1,
            originalName: valid.safeName,
            fileType: valid.type,
            mimeType: valid.mimeType,
            sizeBytes: file.buffer.length,
            checksum: createHash('sha256').update(file.buffer).digest('hex'),
            storageKey,
          },
        },
      },
    });
  } catch (error) {
    await getStorage().delete(storageKey).catch(() => undefined);
    throw error;
  }

  ingestionQueue.enqueue(versionId);
  return serializeDocument(await findOwnedDocument(userId, documentId));
}

/**
 * Upload a new version. The current version keeps answering questions until
 * the new one is fully indexed; the pipeline then switches atomically.
 */
export async function replaceDocument(userId: string, documentId: string, file: IncomingFile) {
  const valid = checkFile(file);
  const document = await findOwnedDocument(userId, documentId);
  const latest = document.versions[0];
  if (latest && (latest.status === 'UPLOADED' || latest.status === 'PROCESSING')) {
    throw conflict('This document is still being processed. Try again when it finishes.');
  }

  const versionId = randomUUID();
  const storageKey = storageKeyFor(userId, documentId, versionId, valid.extension);
  await getStorage().save(storageKey, file.buffer);
  try {
    await prisma.documentVersion.create({
      data: {
        id: versionId,
        documentId,
        userId,
        version: (latest?.version ?? 0) + 1,
        originalName: valid.safeName,
        fileType: valid.type,
        mimeType: valid.mimeType,
        sizeBytes: file.buffer.length,
        checksum: createHash('sha256').update(file.buffer).digest('hex'),
        storageKey,
      },
    });
  } catch (error) {
    await getStorage().delete(storageKey).catch(() => undefined);
    // Unique (documentId, version) — two replacements raced.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw conflict('Another replacement for this document is already in progress.');
    }
    throw error;
  }

  ingestionQueue.enqueue(versionId);
  return serializeDocument(await findOwnedDocument(userId, documentId));
}

export async function listDocuments(userId: string, search?: string) {
  const documents = await prisma.document.findMany({
    where: { userId, ...(search ? { name: { contains: search, mode: 'insensitive' as const } } : {}) },
    include: documentInclude,
    orderBy: { createdAt: 'desc' },
  });
  return documents.map(serializeDocument);
}

export async function getDocument(userId: string, documentId: string) {
  return serializeDocument(await findOwnedDocument(userId, documentId));
}

export async function listVersions(userId: string, documentId: string) {
  const document = await findOwnedDocument(userId, documentId);
  const versions = await prisma.documentVersion.findMany({
    where: { documentId, userId },
    orderBy: { version: 'desc' },
  });
  return versions.map((version) => serializeVersion(version, document.activeVersionId));
}

/** Roll back (or forward) to any fully processed version. */
export async function activateVersion(userId: string, documentId: string, versionId: string) {
  await findOwnedDocument(userId, documentId);
  const version = await prisma.documentVersion.findFirst({ where: { id: versionId, documentId, userId } });
  if (!version) throw notFound('Version');
  if (version.status !== 'READY') throw badRequest('Only fully processed versions can be activated.');

  await prisma.document.update({
    where: { id: documentId },
    data: { activeVersionId: version.id, name: version.originalName, fileType: version.fileType, mimeType: version.mimeType },
  });
  return serializeDocument(await findOwnedDocument(userId, documentId));
}

/** Manually retry the newest version after it failed. */
export async function retryDocument(userId: string, documentId: string) {
  const document = await findOwnedDocument(userId, documentId);
  const latest = document.versions[0];
  if (!latest || latest.status !== 'FAILED') throw badRequest('Only failed documents can be retried.');

  await prisma.documentVersion.update({
    where: { id: latest.id },
    data: { status: 'UPLOADED', attempts: 0, error: null },
  });
  ingestionQueue.enqueue(latest.id);
  return serializeDocument(await findOwnedDocument(userId, documentId));
}

/**
 * Delete a document and everything derived from it. Rows (chunks + embeddings,
 * versions / processing records, the document) go in one transaction, so
 * retrieval can never see a half-deleted document. Files are removed afterwards:
 * an orphaned file is harmless, a row pointing at a missing file is not.
 */
export async function deleteDocument(userId: string, documentId: string) {
  const document = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: { id: true, versions: { select: { storageKey: true } } },
  });
  if (!document) throw notFound('Document');

  await prisma.$transaction([
    prisma.document.update({ where: { id: documentId }, data: { activeVersionId: null } }),
    // Detach it from every chat that had it attached.
    prisma.$executeRaw`UPDATE "Conversation" SET "documentIds" = array_remove("documentIds", ${documentId}) WHERE "userId" = ${userId} AND ${documentId} = ANY("documentIds")`,
    // Purge it from old messages: cited snippets (text of the deleted file) and attachment cards.
    prisma.$executeRaw`UPDATE "Message" SET
        "citations" = (SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM jsonb_array_elements("citations") e WHERE e->>'documentId' IS DISTINCT FROM ${documentId}),
        "attachments" = CASE WHEN "attachments" IS NULL THEN NULL
          ELSE (SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM jsonb_array_elements("attachments") e WHERE e->>'id' IS DISTINCT FROM ${documentId}) END
      WHERE "userId" = ${userId}
        AND (("citations" IS NOT NULL AND jsonb_typeof("citations") = 'array' AND "citations" @> ${JSON.stringify([{ documentId }])}::jsonb)
          OR ("attachments" IS NOT NULL AND jsonb_typeof("attachments") = 'array' AND "attachments" @> ${JSON.stringify([{ id: documentId }])}::jsonb))`,
    prisma.documentChunk.deleteMany({ where: { documentId, userId } }),
    prisma.documentVersion.deleteMany({ where: { documentId, userId } }),
    prisma.document.delete({ where: { id: documentId } }),
  ]);

  const storage = getStorage();
  for (const version of document.versions) {
    await storage
      .delete(version.storageKey)
      .catch((error) => logger.warn('Could not delete stored file', { key: version.storageKey, error: errorMessage(error) }));
  }
}

/** Resolve the stored file for a document (active version by default) — owner only. */
export async function getDocumentFile(userId: string, documentId: string, versionId?: string) {
  const document = await findOwnedDocument(userId, documentId);
  const targetId = versionId ?? document.activeVersionId ?? document.versions[0]?.id;
  const version = targetId
    ? await prisma.documentVersion.findFirst({ where: { id: targetId, documentId, userId } })
    : null;
  if (!version) throw notFound('File');
  return { name: version.originalName, fileType: version.fileType, storageKey: version.storageKey, sizeBytes: version.sizeBytes };
}

/** Which of these ids are documents owned by the user? */
export async function filterOwnedDocumentIds(userId: string, documentIds: string[]): Promise<string[]> {
  if (documentIds.length === 0) return [];
  const owned = await prisma.document.findMany({ where: { userId, id: { in: documentIds } }, select: { id: true } });
  return owned.map((document) => document.id);
}
