import mammoth from 'mammoth';
import { extractText, getDocumentProxy, getMeta } from 'unpdf';
import type { FileType } from '../../utils/fileValidation';
import { UnprocessableDocumentError } from '../../utils/errors';
import { errorMessage, logger } from '../../utils/logger';
import { layoutToText, renderTable, type TextItem } from './layout';

export interface ParsedPage {
  /** 1-based page number, or null for formats without pages (DOCX, TXT, Markdown). */
  pageNumber: number | null;
  text: string;
}

export interface ParsedDocument {
  pages: ParsedPage[];
  pageCount: number | null;
  metadata: Record<string, string | number>;
}

function pickMetadata(info: Record<string, unknown> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of ['Title', 'Author', 'Subject', 'Creator', 'Producer', 'CreationDate', 'ModDate']) {
    const value = info?.[key];
    if (typeof value === 'string' && value.trim()) result[key.charAt(0).toLowerCase() + key.slice(1)] = value.trim().slice(0, 500);
  }
  return result;
}

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

/**
 * One page of text with tables preserved as Markdown (see layout.ts). If layout analysis
 * fails for a page, that page falls back to plain extraction rather than failing the document.
 */
async function pageText(pdf: PdfDocument, number: number): Promise<string> {
  try {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    const items: TextItem[] = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      items.push({ str: item.str, x: item.transform[4] ?? 0, y: item.transform[5] ?? 0, width: item.width, height: item.height || Math.abs(item.transform[3] ?? 0) });
    }
    page.cleanup();
    return layoutToText(items);
  } catch (error) {
    logger.warn('PDF layout analysis failed, using plain text for this page', { page: number, error: errorMessage(error) });
    const { text } = await extractText(pdf, { mergePages: false });
    return text[number - 1] ?? '';
  }
}

async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
  } catch (error) {
    const reason = error instanceof Error && /password/i.test(error.message) ? 'it is password protected' : 'it appears to be corrupt';
    throw new UnprocessableDocumentError(`This PDF could not be opened because ${reason}.`);
  }

  try {
    const totalPages = pdf.numPages;
    const pages: ParsedPage[] = [];
    for (let number = 1; number <= totalPages; number++) {
      pages.push({ pageNumber: number, text: await pageText(pdf, number) });
    }
    let metadata: Record<string, string | number> = {};
    try {
      const meta = await getMeta(pdf);
      metadata = pickMetadata(meta.info as Record<string, unknown>);
    } catch {
      /* metadata is optional */
    }
    return { pages, pageCount: totalPages, metadata };
  } catch (error) {
    if (error instanceof UnprocessableDocumentError) throw error;
    throw new UnprocessableDocumentError('Text could not be extracted from this PDF.');
  } finally {
    await pdf.cleanup().catch(() => undefined);
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (text: string) =>
  text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (code.startsWith('#')) {
      const point = code[1]!.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
// Entities are decoded once, in htmlToText, after every tag is gone (decoding earlier would turn "&lt;c&gt;" into a fake tag).
const stripTags = (html: string) => html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** Convert mammoth's simple HTML (headings, lists, paragraphs, tables) to text with Markdown tables. */
export function htmlToText(html: string): string {
  const withTables = html.replace(/<table[\s\S]*?<\/table>/gi, (table) => {
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((row) => [...row[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => stripTags(cell[1] ?? '')));
    const width = Math.max(0, ...rows.map((row) => row.length));
    if (rows.length === 0 || width === 0) return '';
    return '\n\n' + renderTable(rows.map((row) => Object.assign(new Array<string>(width).fill(''), row))) + '\n\n';
  });

  return decodeEntities(
    withTables
      .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, text: string) => '\n\n' + '#'.repeat(Number(level)) + ' ' + stripTags(text) + '\n\n')
      .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, text: string) => '\n- ' + stripTags(text))
      .replace(/<\/(p|ul|ol)>/gi, '\n\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<(?!\|)[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  try {
    // HTML (not raw text) so that tables survive: raw text flattens every cell onto its own line.
    const { value } = await mammoth.convertToHtml({ buffer });
    return { pages: [{ pageNumber: null, text: htmlToText(value) }], pageCount: null, metadata: {} };
  } catch {
    throw new UnprocessableDocumentError('This DOCX file could not be read. It may be corrupt.');
  }
}

function parseText(buffer: Buffer): ParsedDocument {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new UnprocessableDocumentError('This file is not valid UTF-8 text.');
  }
  return { pages: [{ pageNumber: null, text: text.replace(/^\uFEFF/, '') }], pageCount: null, metadata: {} };
}

/** Extract text (per page where the format has pages) and metadata from an uploaded file. */
export async function parseDocument(buffer: Buffer, type: FileType): Promise<ParsedDocument> {
  const parsed = type === 'pdf' ? await parsePdf(buffer) : type === 'docx' ? await parseDocx(buffer) : parseText(buffer);

  const characters = parsed.pages.reduce((sum, page) => sum + page.text.trim().length, 0);
  if (characters === 0) {
    throw new UnprocessableDocumentError(
      type === 'pdf'
        ? 'No extractable text found. Scanned or image-only PDFs are not supported (no OCR).'
        : 'The document contains no text.',
    );
  }
  parsed.metadata.characters = characters;
  return parsed;
}
