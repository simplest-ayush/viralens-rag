import path from 'node:path';

export type FileType = 'pdf' | 'docx' | 'txt' | 'md';

interface TypeRule {
  type: FileType;
  extensions: string[];
  /** MIME types browsers are known to send for this extension. */
  mimeTypes: string[];
  /** Canonical MIME type we store and serve — never the client-supplied one. */
  canonicalMime: string;
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const RULES: TypeRule[] = [
  { type: 'pdf', extensions: ['.pdf'], mimeTypes: ['application/pdf'], canonicalMime: 'application/pdf' },
  { type: 'docx', extensions: ['.docx'], mimeTypes: [DOCX_MIME], canonicalMime: DOCX_MIME },
  { type: 'txt', extensions: ['.txt'], mimeTypes: ['text/plain'], canonicalMime: 'text/plain' },
  {
    type: 'md',
    extensions: ['.md', '.markdown'],
    // Browsers disagree about Markdown; several send nothing or octet-stream.
    mimeTypes: ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream', ''],
    canonicalMime: 'text/markdown',
  },
];

export const SUPPORTED_EXTENSIONS = RULES.flatMap((rule) => rule.extensions);

export interface ValidatedFile {
  type: FileType;
  mimeType: string;
  extension: string;
  /** Display name: safe to show, never used to build a filesystem path. */
  safeName: string;
}

export type ValidationResult = { ok: true; file: ValidatedFile } | { ok: false; reason: string };

/** Multer decodes multipart filenames as latin1; recover UTF-8 names. */
function decodeFilename(name: string): string {
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}

/** Strip directories and control characters; cap the length. */
export function sanitizeFilename(rawName: string): string {
  const base = decodeFilename(rawName).split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'document';
  if (cleaned.length <= 200) return cleaned;
  const ext = path.extname(cleaned);
  return cleaned.slice(0, 200 - ext.length) + ext;
}

function isUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

/** Does the content actually look like the claimed type? (magic bytes) */
function contentMatches(type: FileType, buffer: Buffer): boolean {
  switch (type) {
    case 'pdf':
      return buffer.subarray(0, 1024).includes('%PDF-');
    case 'docx':
      // DOCX is a ZIP container: local file header "PK\x03\x04".
      return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
    case 'txt':
    case 'md':
      return isUtf8Text(buffer);
  }
}

/**
 * Three independent checks: extension allow-list, MIME allow-list for that
 * extension, and content sniffing. All must agree.
 */
export function validateUpload(input: { originalName: string; mimeType: string; buffer: Buffer }): ValidationResult {
  const safeName = sanitizeFilename(input.originalName);
  const extension = path.extname(safeName).toLowerCase();
  const rule = RULES.find((candidate) => candidate.extensions.includes(extension));
  if (!rule) {
    return { ok: false, reason: 'Unsupported file type. Upload a PDF, DOCX, TXT or Markdown file.' };
  }
  const mime = (input.mimeType ?? '').toLowerCase().split(';')[0]!.trim();
  if (!rule.mimeTypes.includes(mime)) {
    return { ok: false, reason: `File type mismatch: "${extension}" files cannot have content type "${mime || 'unknown'}".` };
  }
  if (input.buffer.length === 0) return { ok: false, reason: 'The file is empty.' };
  if (!contentMatches(rule.type, input.buffer)) {
    return { ok: false, reason: `The file content is not a valid ${rule.type.toUpperCase()} document.` };
  }
  return { ok: true, file: { type: rule.type, mimeType: rule.canonicalMime, extension, safeName } };
}

export function canonicalMimeFor(type: string): string {
  return RULES.find((rule) => rule.type === type)?.canonicalMime ?? 'application/octet-stream';
}
