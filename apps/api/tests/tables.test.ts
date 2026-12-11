import { describe, expect, it } from 'vitest';
import { buildLines, layoutToText, type TextItem } from '../src/services/ingestion/layout';
import { chunkDocument } from '../src/services/ingestion/chunker';
import { htmlToText, parseDocument } from '../src/services/ingestion/parser';
import { retrieve } from '../src/services/retrieval.service';
import { app, createUser, ingestionQueue, makeDocxWithTable, makeTablePdf, prisma, request, uploadFile, type TestUser } from './helpers';

const item = (str: string, x: number, y: number, width = str.length * 5, height = 10): TextItem => ({ str, x, y, width, height });

describe('layout analysis', () => {
  it('turns aligned columns into a Markdown table and keeps prose as prose', () => {
    const items = [
      item('Quarterly pricing overview for the enterprise plans.', 50, 700),
      item('Plan', 50, 650), item('Price', 200, 650), item('Seats', 350, 650),
      item('Starter', 50, 634), item('19.00', 200, 634), item('3', 350, 634),
      item('Business', 50, 618), item('49.00', 200, 618), item('25', 350, 618),
      item('Prices exclude tax.', 50, 570),
    ];
    expect(layoutToText(items)).toBe(
      [
        'Quarterly pricing overview for the enterprise plans.',
        '| Plan | Price | Seats |\n| --- | --- | --- |\n| Starter | 19.00 | 3 |\n| Business | 49.00 | 25 |',
        'Prices exclude tax.',
      ].join('\n\n'),
    );
  });

  it('joins words of one sentence and does not mistake normal spacing for columns', () => {
    const items = [item('The', 50, 700, 15), item('notice', 68, 700, 30), item('period', 101, 700, 30), item('is', 134, 700, 10), item('thirty', 147, 700, 30)];
    expect(buildLines(items)[0]!.cells).toHaveLength(1);
    expect(layoutToText(items)).toBe('The notice period is thirty');
  });

  it('keeps empty cells in place and folds a wrapped cell into its row', () => {
    const items = [
      item('Item', 50, 700), item('Note', 250, 700), item('Cost', 400, 700),
      item('Setup', 50, 684), item('12.50', 400, 684),
      item('Hosting', 50, 668), item('billed monthly', 250, 668), item('9.00', 400, 668),
      item('and prorated', 250, 656),
    ];
    const text = layoutToText(items);
    expect(text).toContain('| Setup |');
    expect(text).toContain('| Hosting | billed monthly and prorated | 9.00 |');
  });

  it('does not turn two-column prose, or a lone header/footer line, into a table', () => {
    const left = 'This is the first column of a newspaper style layout with long sentences';
    const right = 'and this is the second column which also contains plenty of running text';
    const prose = [0, 1, 2, 3].flatMap((i) => [item(left, 50, 700 - i * 14, 330), item(right, 450, 700 - i * 14, 330)]);
    expect(layoutToText(prose)).not.toContain('| --- |');
    expect(layoutToText([item('Annual Report', 50, 780), item('Page 3', 500, 780)])).not.toContain('|');
  });

  it('escapes pipes inside cells', () => {
    const items = [item('Key', 50, 700), item('Value', 200, 700), item('a|b', 50, 684), item('x', 200, 684)];
    expect(layoutToText(items)).toContain('| a\\|b | x |');
  });
});

describe('tables in real files', () => {
  it('extracts a PDF table row by row, with prose around it intact', async () => {
    const buffer = await makeTablePdf([
      {
        intro: 'Pricing for the enterprise plans.',
        rows: [
          ['Plan', 'Monthly price', 'Seats', 'Support'],
          ['Starter', '19.00', '3', 'Email'],
          ['Business', '49.00', '25', 'Chat'],
          ['Enterprise', '199.00', 'Unlimited', 'Phone'],
        ],
      },
    ]);
    const { pages } = await parseDocument(buffer, 'pdf');
    expect(pages[0]!.text).toContain('Pricing for the enterprise plans.');
    expect(pages[0]!.text).toContain('| Plan | Monthly price | Seats | Support |');
    expect(pages[0]!.text).toContain('| Business | 49.00 | 25 | Chat |');
    expect(pages[0]!.text).toContain('| Enterprise | 199.00 | Unlimited | Phone |');
  });

  it('extracts a DOCX table as a Markdown table, in reading order', async () => {
    const buffer = await makeDocxWithTable('Delivery schedule', [
      ['Milestone', 'Date', 'Owner'],
      ['Design', '2026-03-01', 'Maria'],
      ['Launch', '2026-06-15', 'Tom'],
    ]);
    const { pages } = await parseDocument(buffer, 'docx');
    const text = pages[0]!.text;
    expect(text).toContain('| Milestone | Date | Owner |');
    expect(text).toContain('| Launch | 2026-06-15 | Tom |');
    expect(text.indexOf('Delivery schedule')).toBeLessThan(text.indexOf('| Milestone'));
    expect(text.indexOf('| Launch')).toBeLessThan(text.indexOf('Closing remarks after the table.'));
  });

  it('converts simple HTML to text safely', () => {
    expect(htmlToText('<h2>Title &amp; more</h2><p>One<br />two</p><ul><li>a</li><li>b &lt;c&gt;</li></ul>')).toBe('## Title & more\n\nOne\ntwo\n\n- a\n- b <c>');
  });
});

describe('table-aware chunking', () => {
  const tableText = (rowCount: number) =>
    [
      '| SKU | Product | Price |',
      '| --- | --- | --- |',
      ...Array.from({ length: rowCount }, (_, i) => `| SKU-${1000 + i} | Product number ${1000 + i} deluxe edition | ${(10 + i / 10).toFixed(2)} |`),
    ].join('\n');

  it('never splits a row, covers every row once, and repeats the header on every chunk', () => {
    const chunks = chunkDocument([{ pageNumber: 1, text: `Catalogue.\n\n${tableText(120)}` }], { maxTokens: 300, overlapTokens: 0 });
    expect(chunks.length).toBeGreaterThan(3);

    const rowsSeen: string[] = [];
    for (const chunk of chunks) {
      const lines = chunk.content.split('\n');
      if (chunk.index > 0) expect(lines.slice(0, 2)).toEqual(['| SKU | Product | Price |', '| --- | --- | --- |']);
      for (const line of lines.filter((candidate) => /^\| SKU-/.test(candidate))) {
        expect(line).toMatch(/^\| SKU-\d+ \| Product number \d+ deluxe edition \| \d+\.\d\d \|$/);
        rowsSeen.push(line);
      }
    }
    expect(rowsSeen).toHaveLength(120);
    expect(new Set(rowsSeen).size).toBe(120);
  });

  it('keeps normal prose chunking unchanged', () => {
    const prose = 'This sentence is plain prose. '.repeat(200);
    const chunks = chunkDocument([{ pageNumber: null, text: prose }], { maxTokens: 300, overlapTokens: 40 });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => !chunk.content.includes('| ---'))).toBe(true);
  });
});

describe('long, table-heavy PDFs end to end', () => {
  const PAGES = 60;
  const ROWS_PER_PAGE = 24;
  let user: TestUser;
  let documentId: string;
  let versionId: string;

  it('ingests a 60-page PDF full of tables', async () => {
    user = await createUser();
    const pages = Array.from({ length: PAGES }, (_, p) => ({
      intro: `Inventory report, section ${p + 1}. Figures are listed per product.`,
      rows: [
        ['SKU', 'Product', 'Unit price', 'In stock'],
        ...Array.from({ length: ROWS_PER_PAGE }, (_, r) => {
          const n = p * ROWS_PER_PAGE + r;
          return [`SKU-${String(n).padStart(4, '0')}`, `Gadget${String(n).padStart(4, '0')}x`, (5 + n * 0.37).toFixed(2), String(100 + ((n * 7) % 900))];
        }),
      ],
    }));
    const buffer = await makeTablePdf(pages, 120);

    const started = Date.now();
    const response = await uploadFile(user, 'inventory.pdf', buffer);
    expect(response.status).toBe(201);
    await ingestionQueue.onIdle();
    const seconds = (Date.now() - started) / 1000;

    documentId = response.body.documents?.[0]?.id ?? response.body.document?.id ?? response.body.id;
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId } });
    versionId = version.id;
    expect(doc.activeVersionId).toBe(version.id);
    expect(version.status).toBe('READY');
    expect(await prisma.documentChunk.count({ where: { versionId } })).toBeGreaterThanOrEqual(PAGES);
    expect(seconds).toBeLessThan(90);
  }, 120_000);

  it('keeps every row complete, under its header, on the right page', async () => {
    const chunks = await prisma.documentChunk.findMany({ where: { versionId }, orderBy: { chunkIndex: 'asc' } });
    let rows = 0;
    for (const chunk of chunks) {
      const lines = chunk.content.split('\n');
      expect(lines.some((line) => line.startsWith('| SKU | Product | Unit price | In stock |'))).toBe(true);
      for (const line of lines.filter((candidate) => /^\| SKU-\d{4} /.test(candidate))) {
        expect(line).toMatch(/^\| SKU-(\d{4}) \| Gadget\1x \| \d+\.\d\d \| \d+ \|$/);
        const n = Number(/SKU-(\d{4})/.exec(line)![1]);
        expect(chunk.pageStart).toBe(Math.floor(n / ROWS_PER_PAGE) + 1);
        rows++;
      }
    }
    expect(rows).toBe(PAGES * ROWS_PER_PAGE);
  });

  it('finds one specific row among 1,440 and cites the right page', async () => {
    const n = 937;
    const id = String(n).padStart(4, '0');
    const hits = await retrieve({ userId: user.id, query: `What is the unit price of Gadget${id}x?`, documentIds: [documentId] });
    expect(hits[0]!.content).toContain(`| SKU-${id} | Gadget${id}x |`);
    expect(hits[0]!.content).toContain('| SKU | Product | Unit price | In stock |');
    expect(hits[0]!.pageStart).toBe(Math.floor(n / ROWS_PER_PAGE) + 1);
  });
});

void app;
void request;
