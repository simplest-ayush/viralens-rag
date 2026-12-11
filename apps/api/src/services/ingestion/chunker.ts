import { decode, encode } from 'gpt-tokenizer';
import type { ParsedPage } from './parser';

export interface Chunk {
  index: number;
  content: string;
  tokenCount: number;
  /** First / last source page covered by this chunk (null for page-less formats). */
  pageStart: number | null;
  pageEnd: number | null;
}

export interface ChunkOptions {
  maxTokens: number;
  overlapTokens: number;
}

interface Segment {
  text: string;
  tokens: number;
  page: number | null;
  /** True if this segment starts a new paragraph (rendered with a blank line before it). */
  paragraphStart: boolean;
  /** True for text repeated from the previous chunk; it is context, not this chunk's own content. */
  overlap?: boolean;
  /** A table row: rendered on its own line directly under the previous row. */
  lineStart?: boolean;
  /** For table rows: the table's header (column names + separator), repeated whenever a chunk starts mid-table. */
  header?: Segment;
  isHeader?: boolean;
}

const TABLE_ROW = /^\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\|[\s:|-]*-[\s:|-]*\|\s*$/;

/** A paragraph that is a Markdown table: header row, separator row, then at least one row. */
function parseTable(paragraph: string): { header: string; rows: string[] } | null {
  const lines = paragraph.split('\n').map((line) => line.trim());
  if (lines.length < 3 || !lines.every((line) => TABLE_ROW.test(line)) || !TABLE_SEPARATOR.test(lines[1]!)) return null;
  return { header: `${lines[0]}\n${lines[1]}`, rows: lines.slice(2) };
}

/**
 * Chunks never straddle a page break, unless the text collected so far is smaller than
 * this (a title page, a heading at the bottom of a page): tiny fragments make poor
 * retrieval units, so they are merged into the following page.
 */
const MIN_PAGE_CHUNK_TOKENS = 64;

export const countTokens = (text: string): number => encode(text).length;

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '') // Postgres text columns reject NUL bytes
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Hard split for text with no usable sentence boundaries (tables, minified data…). */
function splitByTokens(text: string, maxTokens: number): string[] {
  const tokens = encode(text);
  const parts: string[] = [];
  for (let start = 0; start < tokens.length; start += maxTokens) {
    const part = decode(tokens.slice(start, start + maxTokens)).trim();
    if (part) parts.push(part);
  }
  return parts;
}

/**
 * Break a page into packable units: whole paragraphs when they are small,
 * otherwise sentences, otherwise fixed token windows. Keeping units small
 * relative to the chunk size lets the packer fill chunks close to the target
 * and lets the overlap land on a sentence boundary.
 */
function segmentPage(page: ParsedPage, maxTokens: number): Segment[] {
  const unitLimit = Math.max(40, Math.floor(maxTokens / 4));
  const segments: Segment[] = [];

  for (const rawParagraph of normalizeText(page.text).split(/\n{2,}/)) {
    const paragraph = rawParagraph.trim();
    if (!paragraph) continue;

    // Tables: every row is its own unit (never split mid-row) and remembers its header.
    const table = parseTable(paragraph);
    if (table) {
      const header: Segment = { text: table.header, tokens: countTokens(table.header), page: page.pageNumber, paragraphStart: true, isHeader: true };
      segments.push(header);
      for (const row of table.rows) {
        const rowTokens = countTokens(row);
        const pieces = rowTokens <= maxTokens ? [row] : splitByTokens(row, maxTokens); // absurdly long single row
        pieces.forEach((piece) =>
          segments.push({ text: piece, tokens: pieces.length === 1 ? rowTokens : countTokens(piece), page: page.pageNumber, paragraphStart: false, lineStart: true, header }),
        );
      }
      continue;
    }

    const paragraphTokens = countTokens(paragraph);
    if (paragraphTokens <= unitLimit) {
      segments.push({ text: paragraph, tokens: paragraphTokens, page: page.pageNumber, paragraphStart: true });
      continue;
    }

    let first = true;
    for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
      const trimmed = sentence.trim();
      if (!trimmed) continue;
      const sentenceTokens = countTokens(trimmed);
      const pieces = sentenceTokens <= unitLimit ? [trimmed] : splitByTokens(trimmed, unitLimit);
      for (const piece of pieces) {
        segments.push({
          text: piece,
          tokens: pieces.length === 1 ? sentenceTokens : countTokens(piece),
          page: page.pageNumber,
          paragraphStart: first,
        });
        first = false;
      }
    }
  }
  return segments;
}

/** The trailing segments of a finished chunk that are repeated at the start of the next one. */
function overlapTail(segments: Segment[], overlapTokens: number): Segment[] {
  if (overlapTokens <= 0) return [];
  const tail: Segment[] = [];
  let total = 0;
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!;
    if (total + segment.tokens > overlapTokens) break;
    tail.unshift({ ...segment, overlap: true });
    total += segment.tokens;
  }
  if (tail.length > 0) return tail;

  // The last unit alone is larger than the overlap budget: repeat only its tail.
  const last = segments[segments.length - 1];
  if (!last) return [];
  const text = decode(encode(last.text).slice(-overlapTokens)).trim();
  return text ? [{ text, tokens: countTokens(text), page: last.page, paragraphStart: false, overlap: true }] : [];
}

function render(segments: Segment[]): string {
  return segments.map((segment, i) => (i === 0 ? '' : segment.lineStart ? '\n' : segment.paragraphStart ? '\n\n' : ' ') + segment.text).join('');
}

/**
 * Split a parsed document into ~maxTokens chunks with ~overlapTokens of
 * overlap, tracking which source pages every chunk covers so citations can
 * point at real page numbers.
 *
 * Citation precision rules:
 *  - Chunks are closed at page breaks (unless they are still tiny), so a chunk maps
 *    to a single page and a citation can say "Page 4" rather than "Pages 3–5".
 *  - Overlap is applied inside running text (within a page, and throughout page-less
 *    formats) but not across a page break, so a chunk never contains a copy of the
 *    previous page.
 */
export function chunkDocument(pages: ParsedPage[], options: ChunkOptions): Chunk[] {
  const { maxTokens, overlapTokens } = options;
  const segments = pages.flatMap((page) => segmentPage(page, maxTokens));

  const chunks: Chunk[] = [];
  let current: Segment[] = [];
  let currentTokens = 0;

  const flush = () => {
    if (current.length === 0) return;
    const content = render(current);
    const pageNumbers = current
      .filter((segment) => !segment.overlap)
      .map((segment) => segment.page)
      .filter((page): page is number => page !== null);
    chunks.push({
      index: chunks.length,
      content,
      tokenCount: countTokens(content),
      pageStart: pageNumbers.length ? Math.min(...pageNumbers) : null,
      pageEnd: pageNumbers.length ? Math.max(...pageNumbers) : null,
    });
  };

  let previousPage: number | null = null;
  for (const segment of segments) {
    const pageBreak = previousPage !== null && segment.page !== previousPage;
    previousPage = segment.page;
    const full = currentTokens + segment.tokens > maxTokens;
    const ownTokens = current.reduce((sum, item) => sum + (item.overlap ? 0 : item.tokens), 0);
    const closeAtPageBreak = pageBreak && ownTokens >= Math.min(MIN_PAGE_CHUNK_TOKENS, maxTokens / 2);

    if (current.some((item) => !item.overlap) && (full || closeAtPageBreak)) {
      flush();
      // Overlap is for continuity inside running text. Across a page break it would copy
      // the previous page into this chunk and blur what the citation points at.
      current = closeAtPageBreak ? [] : overlapTail(current, overlapTokens);
      currentTokens = current.reduce((sum, item) => sum + item.tokens, 0);
    }
    // A chunk that starts in the middle of a table gets the table's header row, so every
    // row stays readable ("49.00" is meaningless without knowing it sits under "Price").
    const header = segment.header;
    if (header && !current.some((item) => item.isHeader && item.text === header.text) && current.every((item) => item.header === header)) {
      current.unshift({ ...header, overlap: true });
      currentTokens += header.tokens;
    }
    current.push(segment);
    currentTokens += segment.tokens;
  }
  flush();

  return chunks;
}
