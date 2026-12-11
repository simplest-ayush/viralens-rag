import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../middleware/auth';
import * as documents from '../services/document.service';
import { getStorage } from '../services/storage';
import { AppError, badRequest } from '../utils/errors';
import { canonicalMimeFor, sanitizeFilename } from '../utils/fileValidation';

const idParam = z.object({ id: z.string().min(1).max(64) });
const versionParams = idParam.extend({ versionId: z.string().min(1).max(64) });
const listQuery = z.object({ q: z.string().trim().max(200).optional() });
const fileQuery = z.object({ versionId: z.string().min(1).max(64).optional() });

const toIncoming = (file: Express.Multer.File): documents.IncomingFile => ({
  originalName: file.originalname,
  mimeType: file.mimetype,
  buffer: file.buffer,
});

/** POST /api/documents/upload — one or many files; each is validated independently. */
export async function upload(req: Request, res: Response) {
  const user = currentUser(req);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw badRequest('No files were uploaded. Use the "files" form field.');

  const created: Awaited<ReturnType<typeof documents.createDocument>>[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const file of files) {
    try {
      created.push(await documents.createDocument(user.id, toIncoming(file)));
    } catch (error) {
      if (!(error instanceof AppError) || error.status >= 500) throw error;
      rejected.push({ name: sanitizeFilename(file.originalname), reason: error.message });
    }
  }

  if (created.length === 0) {
    throw new AppError(415, 'UNSUPPORTED_FILE', rejected[0]?.reason ?? 'Upload rejected', { rejected });
  }
  res.status(201).json({ documents: created, rejected });
}

export async function list(req: Request, res: Response) {
  const { q } = listQuery.parse(req.query);
  res.json({ documents: await documents.listDocuments(currentUser(req).id, q || undefined) });
}

export async function get(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  res.json({ document: await documents.getDocument(currentUser(req).id, id) });
}

export async function status(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  const document = await documents.getDocument(currentUser(req).id, id);
  res.json({
    id: document.id,
    status: document.status,
    error: document.error,
    version: document.version,
    pending: document.pending,
    chunkCount: document.chunkCount,
    pageCount: document.pageCount,
  });
}

export async function remove(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  await documents.deleteDocument(currentUser(req).id, id);
  res.status(204).end();
}

export async function replace(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  if (!req.file) throw badRequest('No file was uploaded. Use the "file" form field.');
  const document = await documents.replaceDocument(currentUser(req).id, id, toIncoming(req.file));
  res.status(202).json({ document });
}

export async function versions(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  res.json({ versions: await documents.listVersions(currentUser(req).id, id) });
}

export async function activateVersion(req: Request, res: Response) {
  const { id, versionId } = versionParams.parse(req.params);
  res.json({ document: await documents.activateVersion(currentUser(req).id, id, versionId) });
}

export async function retry(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  res.status(202).json({ document: await documents.retryDocument(currentUser(req).id, id) });
}

/** GET /api/documents/:id/file — the original file, for "open source document". */
export async function file(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  const { versionId } = fileQuery.parse(req.query);
  const stored = await documents.getDocumentFile(currentUser(req).id, id, versionId);

  // Content type comes from OUR validated type, never from the uploader. Text is
  // always served as text/plain so uploaded markup can never execute in our origin.
  const contentType =
    stored.fileType === 'pdf' ? 'application/pdf' : stored.fileType === 'docx' ? canonicalMimeFor('docx') : 'text/plain; charset=utf-8';
  const disposition = stored.fileType === 'docx' ? 'attachment' : 'inline';

  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(stored.sizeBytes));
  res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(stored.name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  // Chrome's PDF viewer refuses sandboxed documents, so only non-PDF responses are sandboxed.
  if (stored.fileType === 'pdf') res.removeHeader('Content-Security-Policy');
  else res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");

  const stream = getStorage().stream(stored.storageKey);
  stream.on('error', () => {
    if (!res.headersSent) res.status(404).json({ error: { code: 'NOT_FOUND', message: 'File not found' } });
    else res.destroy();
  });
  stream.pipe(res);
}
