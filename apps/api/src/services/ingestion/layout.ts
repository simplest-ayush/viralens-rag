/**
 * Layout-aware text reconstruction for PDF pages.
 *
 * pdf.js hands back loose text fragments with x/y positions. Plain text extraction
 * concatenates them in stream order, which destroys tables: cells of one row get
 * separated, columns interleave, and "Price" ends up nowhere near "49.00".
 *
 * Here fragments are grouped into visual lines, lines are split into cells at wide
 * horizontal gaps, and runs of lines whose cells line up in columns are emitted as
 * Markdown tables. Everything else stays ordinary text. The output of this module is
 * text only; the chunker treats Markdown tables specially (rows are never split and
 * the header row is repeated on every chunk of a long table).
 */

export interface TextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Cell {
  x0: number;
  x1: number;
  charWidth: number;
  text: string;
}

export interface Line {
  y: number;
  height: number;
  cells: Cell[];
}

const COLUMN_TOLERANCE = 6; // points: cells whose left edges are this close share a column
const MAX_COLUMNS = 30;

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Group fragments into visual lines (top to bottom) and split each line into cells (left to right). */
export function buildLines(items: TextItem[]): Line[] {
  const usable = items.filter((item) => item.str.trim().length > 0);
  if (usable.length === 0) return [];

  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: { y: number; height: number; items: TextItem[] }[] = [];
  for (const item of sorted) {
    const height = item.height > 0 ? item.height : 10;
    const last = groups.at(-1);
    if (last && Math.abs(last.y - item.y) <= Math.max(2, 0.45 * Math.min(last.height, height))) {
      last.items.push(item);
      last.height = Math.max(last.height, height);
    } else {
      groups.push({ y: item.y, height, items: [item] });
    }
  }

  return groups.map((group) => {
    const cells: Cell[] = [];
    for (const item of [...group.items].sort((a, b) => a.x - b.x)) {
      const charWidth = item.width > 0 ? item.width / Math.max(1, item.str.length) : group.height * 0.5;
      const previous = cells.at(-1);
      if (previous) {
        const gap = item.x - previous.x1;
        const wideGap = Math.max(2.5 * Math.max(previous.charWidth, charWidth), 1.2 * group.height);
        if (gap > wideGap) {
          cells.push({ x0: item.x, x1: item.x + item.width, charWidth, text: item.str });
          continue;
        }
        previous.text += (gap > 0.15 * charWidth ? ' ' : '') + item.str;
        previous.x1 = Math.max(previous.x1, item.x + item.width);
        previous.charWidth = Math.max(previous.charWidth, charWidth);
      } else {
        cells.push({ x0: item.x, x1: item.x + item.width, charWidth, text: item.str });
      }
    }
    for (const cell of cells) cell.text = clean(cell.text);
    return { y: group.y, height: group.height, cells: cells.filter((cell) => cell.text) };
  });
}

interface DetectedTable {
  rows: string[][];
  /** Index of the first line after the table. */
  end: number;
}

/** Left edges that repeat across rows are the table's columns. */
function findColumns(lines: Line[]): number[] {
  const edges = lines.flatMap((line) => line.cells.map((cell) => cell.x0)).sort((a, b) => a - b);
  const clusters: { sum: number; count: number }[] = [];
  for (const edge of edges) {
    const last = clusters.at(-1);
    if (last && Math.abs(last.sum / last.count - edge) <= COLUMN_TOLERANCE) {
      last.sum += edge;
      last.count++;
    } else {
      clusters.push({ sum: edge, count: 1 });
    }
  }
  const needed = Math.max(2, Math.ceil(lines.length * 0.4));
  return clusters.filter((cluster) => cluster.count >= needed).map((cluster) => cluster.sum / cluster.count);
}

const nearest = (columns: number[], x: number) =>
  columns.reduce((best, column, index) => (Math.abs(column - x) < Math.abs(columns[best]! - x) ? index : best), 0);

function detectTable(lines: Line[], start: number): DetectedTable | null {
  if ((lines[start]?.cells.length ?? 0) < 2) return null;

  const run: Line[] = [];
  let end = start;
  while (end < lines.length) {
    const line = lines[end]!;
    const previous = run.at(-1);
    if (previous && previous.y - line.y > 3 * Math.max(previous.height, line.height)) break; // big vertical gap: table is over
    if (line.cells.length >= 2) {
      run.push(line);
      end++;
    } else if (
      run.length > 0 &&
      previous &&
      ((lines[end + 1]?.cells.length ?? 0) >= 2 ? previous.y - line.y <= 1.8 * line.height : previous.y - line.y <= 1.3 * line.height)
    ) {
      run.push(line); // a wrapped cell: one fragment tightly below a row, or between two rows
      end++;
    } else {
      break;
    }
  }

  const multi = run.filter((line) => line.cells.length >= 2);
  if (multi.length < 2) return null;
  const columns = findColumns(multi);
  if (columns.length < 2 || columns.length > MAX_COLUMNS) return null;

  // A trailing single fragment that starts in the first column is text after the table, not a wrapped cell.
  while (run.length > 0 && run.at(-1)!.cells.length === 1 && nearest(columns, run.at(-1)!.cells[0]!.x0) === 0) {
    run.pop();
    end--;
  }

  const rows: string[][] = [];
  for (const line of run) {
    if (line.cells.length === 1) {
      const cell = line.cells[0]!;
      const column = nearest(columns, cell.x0);
      if (column > 0 && rows.length > 0) {
        const row = rows.at(-1)!;
        row[column] = clean(`${row[column] ?? ''} ${cell.text}`);
        continue;
      }
    }
    const row: string[] = new Array(columns.length).fill('');
    for (const cell of line.cells) {
      const column = nearest(columns, cell.x0);
      row[column] = clean(`${row[column] ?? ''} ${cell.text}`);
    }
    rows.push(row);
  }

  // Two-column PROSE (newspaper style, side-by-side text) also lines up in columns but is not a table.
  const cells = rows.flat().filter(Boolean);
  const averageLength = cells.reduce((sum, text) => sum + text.length, 0) / Math.max(1, cells.length);
  const numeric = cells.filter((text) => /\d/.test(text)).length / Math.max(1, cells.length);
  if (columns.length === 2 && averageLength > 40 && numeric < 0.15) return null;

  return { rows, end };
}

const escapeCell = (text: string) => text.replace(/\|/g, '\\|');

export function renderTable(rows: string[][]): string {
  const width = rows[0]!.length;
  const line = (row: string[]) => `| ${row.map((cell) => escapeCell(cell) || ' ').join(' | ')} |`;
  return [line(rows[0]!), `| ${new Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}

/** Page text: prose as lines, tables as Markdown, blocks separated by blank lines. */
export function layoutToText(items: TextItem[]): string {
  const lines = buildLines(items);
  const blocks: string[] = [];
  let prose: string[] = [];
  let previous: Line | undefined;
  const flushProse = () => {
    if (prose.length > 0) blocks.push(prose.join('\n'));
    prose = [];
  };

  let index = 0;
  while (index < lines.length) {
    const table = detectTable(lines, index);
    if (table) {
      flushProse();
      blocks.push(renderTable(table.rows));
      index = table.end;
      previous = lines[index - 1];
      continue;
    }
    const line = lines[index]!;
    if (previous && previous.y - line.y > 1.7 * Math.max(previous.height, line.height)) flushProse();
    prose.push(line.cells.map((cell) => cell.text).join(' '));
    previous = line;
    index++;
  }
  flushProse();
  return blocks.join('\n\n');
}
