import multer from 'multer';
import { env } from '../config/env';

export const MAX_FILES_PER_UPLOAD = 10;

/**
 * Files are buffered in memory (bounded by fileSize x files) so they can be
 * content-sniffed before anything touches disk. Type checks happen in
 * `validateUpload`, which sees the real bytes — not just the client's claims.
 */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxFileSizeBytes, files: MAX_FILES_PER_UPLOAD, fields: 10, parts: MAX_FILES_PER_UPLOAD + 10 },
});
