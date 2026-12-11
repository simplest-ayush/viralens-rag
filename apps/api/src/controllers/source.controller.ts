import type { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '@viral-lens/database';
import { currentUser } from '../middleware/auth';
import { pageLabel } from '../services/prompt';
import { notFound } from '../utils/errors';

const params = z.object({ chunkId: z.string().min(1).max(64) });

/**
 * GET /api/sources/:chunkId — the exact passage behind a citation.
 * Scoped to the owner; a chunk of a deleted document no longer exists, so its
 * citation resolves to 404 rather than to stale text.
 */
export async function get(req: Request, res: Response) {
  const user = currentUser(req);
  const { chunkId } = params.parse(req.params);

  const chunk = await prisma.documentChunk.findFirst({
    where: { id: chunkId, userId: user.id, document: { userId: user.id } },
    include: {
      document: { select: { id: true, name: true, fileType: true, activeVersionId: true } },
      version: { select: { id: true, version: true, originalName: true, pageCount: true } },
    },
  });
  if (!chunk) throw notFound('Source');

  res.json({
    source: {
      chunkId: chunk.id,
      documentId: chunk.documentId,
      documentName: chunk.version.originalName,
      fileType: chunk.document.fileType,
      versionId: chunk.versionId,
      version: chunk.version.version,
      /** False when the document has since been replaced by a newer version. */
      isCurrentVersion: chunk.document.activeVersionId === chunk.versionId,
      chunkIndex: chunk.chunkIndex,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      pageCount: chunk.version.pageCount,
      label: `${chunk.version.originalName}, ${pageLabel(chunk)}`,
      content: chunk.content,
    },
  });
}
