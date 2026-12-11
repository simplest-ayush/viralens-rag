import { Document, Packer, Paragraph } from 'docx';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import request from 'supertest';
import { prisma } from '@viral-lens/database';
import { createApp } from '../src/app';
import { ingestionQueue } from '../src/services/ingestion/queue';

export const app = createApp();

let counter = 0;

export interface TestUser {
  id: string;
  email: string;
  password: string;
  /** Cookie header value carrying the session. */
  cookie: string;
}

export async function createUser(name = 'Test User'): Promise<TestUser> {
  const email = `user${++counter}-${Date.now()}@example.com`;
  const password = 'correct-horse-battery';
  const response = await request(app).post('/api/auth/signup').send({ name, email, password });
  if (response.status !== 201) throw new Error(`signup failed: ${JSON.stringify(response.body)}`);
  const setCookie = response.headers['set-cookie'] as unknown as string[];
  return { id: response.body.user.id, email, password, cookie: setCookie[0]!.split(';')[0]! };
}

/** Build a real PDF with one page per entry. */
export async function makePdf(pages: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = pdf.addPage([612, 792]);
    const words = text.split(/\s+/);
    let line = '';
    let y = 740;
    const flush = () => {
      if (!line) return;
      page.drawText(line, { x: 50, y, size: 11, font });
      y -= 16;
      line = '';
    };
    for (const word of words) {
      if ((line + ' ' + word).length > 85) flush();
      line = line ? `${line} ${word}` : word;
    }
    flush();
  }
  return Buffer.from(await pdf.save());
}

export async function makeDocx(paragraphs: string[]): Promise<Buffer> {
  const document = new Document({ sections: [{ children: paragraphs.map((text) => new Paragraph(text)) }] });
  return Packer.toBuffer(document);
}

export interface TablePage {
  /** A prose line printed above the table. */
  intro?: string;
  rows: string[][];
}

/** A real PDF whose pages hold a rule-less table: each column starts at a fixed x position. */
export async function makeTablePdf(pages: TablePage[], columnWidth = 130): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const { intro, rows } of pages) {
    const page = pdf.addPage([612, 792]);
    let y = 740;
    if (intro) {
      page.drawText(intro, { x: 50, y, size: 11, font });
      y -= 40;
    }
    for (const row of rows) {
      row.forEach((cell, column) => page.drawText(cell, { x: 50 + column * columnWidth, y, size: 10, font }));
      y -= 16;
    }
  }
  return Buffer.from(await pdf.save());
}

export async function makeDocxWithTable(intro: string, rows: string[][]): Promise<Buffer> {
  const { Table, TableCell, TableRow } = await import('docx');
  const table = new Table({
    rows: rows.map((row) => new TableRow({ children: row.map((cell) => new TableCell({ children: [new Paragraph(cell)] })) })),
  });
  return Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(intro), table, new Paragraph('Closing remarks after the table.')] }] }));
}

export async function uploadFile(user: TestUser, name: string, content: Buffer | string, contentType?: string) {
  const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  return request(app)
    .post('/api/documents/upload')
    .set('Cookie', user.cookie)
    .attach('files', buffer, { filename: name, contentType: contentType ?? mimeFor(name) });
}

export function mimeFor(name: string): string {
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (name.endsWith('.md')) return 'text/markdown';
  return 'text/plain';
}

/** Upload and wait until background processing has finished. Returns the fresh document. */
export async function uploadAndProcess(user: TestUser, name: string, content: Buffer | string) {
  const response = await uploadFile(user, name, content);
  if (response.status !== 201) throw new Error(`upload failed: ${JSON.stringify(response.body)}`);
  await ingestionQueue.onIdle();
  const id = response.body.documents[0].id as string;
  const fresh = await request(app).get(`/api/documents/${id}`).set('Cookie', user.cookie);
  return fresh.body.document as { id: string; status: string; name: string; chunkCount: number; activeVersionId: string; version: number };
}

export interface SseEvent {
  event: string;
  data: any;
}

export function parseSse(text: string): SseEvent[] {
  return text
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter(Boolean)
    .map((frame) => {
      const event = /^event: (.+)$/m.exec(frame)?.[1] ?? 'message';
      const data = /^data: (.+)$/m.exec(frame)?.[1] ?? 'null';
      return { event, data: JSON.parse(data) };
    });
}

/** Send a chat message and collect the whole SSE stream. */
export async function ask(user: TestUser, body: { message: string; conversationId?: string; documentIds?: string[] }) {
  const response = await request(app).post('/api/chat').set('Cookie', user.cookie).send(body);
  const events = response.status === 200 ? parseSse(response.text) : [];
  const find = (name: string) => events.find((event) => event.event === name)?.data;
  return {
    status: response.status,
    body: response.body,
    events,
    conversation: find('meta')?.conversation as { id: string; title: string } | undefined,
    sources: (find('sources')?.sources ?? []) as Array<{ marker: string; chunkId: string; documentId: string; documentName: string; pageStart: number | null; label: string }>,
    streamed: events.filter((event) => event.event === 'token').map((event) => event.data.text).join(''),
    answer: find('done')?.assistantMessage as
      | { id: string; content: string; status: string; citations: Array<{ marker: string; chunkId: string; documentId: string; documentName: string; pageStart: number | null; label: string; snippet: string }> }
      | undefined,
  };
}

export { prisma, ingestionQueue, request };
