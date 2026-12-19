/**
 * Orchestrator: markdown → live doc (create) and live doc ← markdown
 * (incremental update). Push diffs the doc read-back against the
 * markdown (lesson 5); regions rebuild via segmented batches; tables
 * are inserted empty, located by read-back, and filled cell-by-cell in
 * reverse order (index-shift safety). writeControl chains through
 * every write (lesson 13).
 */
import type { CanonicalBlock, InlineSpan } from './blocks.ts';
import { spanText } from './blocks.ts';
import {
  buildSegment,
  restyleListRequests,
  restyleRequests,
  restyleTableRequests,
  tableCellTextRequests,
} from './builder.ts';
import { BLOCK_GAP_PT, CALLOUTS, CELL_PARAGRAPH_GAP_PT, TABLE_STYLE, calloutTitleFor, rgb } from './styles.ts';
import { resolveImageSource, stageImage, type LocalImageStager, type StagedImage } from './images.ts';
import {
  buildMetaRequests,
  emitFrontmatter,
  hasMeta,
  mdToCanonicalWithMeta,
  metaEquals,
  parseDocMeta,
} from './meta.ts';
import { diffBlocks, type DiffOp } from './differ.ts';
import {
  cellLayout,
  planTablePatch,
  spliceRequests,
  textEdits,
  type TablePatchPlan,
  type TextEdit,
} from './tablepatch.ts';
import type { DocsClient, GDocDocument, GDocRequest, GDocStructuralElement } from './gdoc.ts';
import { hasPendingSuggestions } from './gdoc.ts';
import { serializeBlocks } from './serialize.ts';
import { markdownToBlocks, splitFrontmatter, stripCommentsSection } from './markdown.ts';
import { docToBlocks } from './reader.ts';
import { isTablePatch, planRegions } from './regions.ts';
import {
  PAGELESS_TABLE_WIDTH_PT,
  PAGE_WIDTH_PT,
  columnWidthRequests,
  planColumnWidths,
  planDocumentWidths,
  shouldCenterColumn,
} from './widths.ts';

export function mdToCanonical(markdown: string): CanonicalBlock[] {
  const { body } = splitFrontmatter(stripCommentsSection(markdown));
  return markdownToBlocks(body);
}

async function revisionOf(client: DocsClient, docId: string): Promise<string | undefined> {
  return (await client.getDocument(docId)).revisionId;
}

function docEndIndex(doc: GDocDocument): number {
  const content = doc.body?.content ?? [];
  return content[content.length - 1]?.endIndex ?? 1;
}

/** The n-th table element (document order) in the body. */



/**
 * Two adjacent tables require a separator paragraph (the API refuses
 * to delete its newline). Shrink it so it reads as spacing, not a
 * blank line (issue #63): tiny font, zero paragraph spacing. The
 * reader drops empty paragraphs, so this is round-trip-invisible.
 */
function shrinkSeparatorRequests(tableStart: number): GDocRequest[] {
  const range = { startIndex: tableStart - 1, endIndex: tableStart };
  return [
    {
      updateTextStyle: {
        range,
        textStyle: { fontSize: { magnitude: 6, unit: 'PT' } },
        fields: 'fontSize',
      },
    },
    {
      updateParagraphStyle: {
        range,
        paragraphStyle: {
          spaceAbove: { magnitude: 0, unit: 'PT' },
          spaceBelow: { magnitude: 0, unit: 'PT' },
        },
        fields: 'spaceAbove,spaceBelow',
      },
    },
  ];
}

/**
 * After an insertTable that absorbed the preceding paragraph's newline,
 * that old newline sits right after the table as an empty paragraph
 * carrying the absorbed block's style (DECISIONS §56). Delete it when a
 * paragraph follows — the API allows that one, unlike the newline
 * before a table. When a table follows instead, Docs needs it as the
 * separator: neutralize its style and shrink it. Emitted FIRST in the
 * table's fill batch — it sits past every cell, so cell indices hold.
 */
function leftoverNewlineRequests(doc: GDocDocument, table: GDocStructuralElement): GDocRequest[] {
  const content = doc.body?.content ?? [];
  const i = content.indexOf(table);
  const leftover = content[i + 1];
  const para = leftover?.paragraph;
  const text = para?.elements?.map((e) => e.textRun?.content ?? '').join('');
  if (!para || text !== '\n' || leftover.startIndex === undefined) return [];
  const range = { startIndex: leftover.startIndex, endIndex: leftover.startIndex + 1 };
  const next = content[i + 2];
  if (next?.paragraph) return [{ deleteContentRange: { range } }];
  if (!next?.table || next.startIndex === undefined) return [];
  return [
    ...(para.bullet ? [{ deleteParagraphBullets: { range } }] : []),
    {
      updateParagraphStyle: {
        range,
        paragraphStyle: { namedStyleType: 'NORMAL_TEXT', alignment: 'START' },
        fields: 'namedStyleType,alignment',
      },
    },
    ...shrinkSeparatorRequests(next.startIndex),
  ];
}

/** An empty, bullet-less paragraph: what a stray blank line is in Docs. */
function isBlankParagraph(el: GDocStructuralElement | undefined): boolean {
  const para = el?.paragraph;
  if (!para || para.bullet) return false;
  const els = para.elements ?? [];
  return els.length === 1 && els[0]!.textRun?.content === '\n';
}

/**
 * Remove blank lines that earlier pushes (or older versions) left above
 * tables and callouts (DECISIONS §81). Markdown can't express a blank
 * paragraph before a table, so any there is an artifact. The API refuses
 * to delete the paragraph directly above a table, so the run is removed
 * by deleting from the preceding paragraph's newline to just before the
 * last blank's: the preceding paragraph merges into that last blank and
 * keeps its own style and text. Between two tables one separator is
 * mandatory, so only the extras go. Returns deletes in reverse document
 * order, ready for one batch.
 */
export function blankBeforeTableRequests(doc: GDocDocument): GDocRequest[] {
  const content = doc.body?.content ?? [];
  const requests: GDocRequest[] = [];
  for (let i = 0; i < content.length; i++) {
    if (!content[i]!.table) continue;
    let first = i;
    while (first > 0 && isBlankParagraph(content[first - 1])) first--;
    const blanks = i - first;
    if (blanks === 0) continue;
    const last = content[i - 1]!;
    const before = content[first - 1];
    let range: { startIndex: number; endIndex: number } | null = null;
    if (before?.paragraph && before.endIndex !== undefined && last.endIndex !== undefined) {
      range = { startIndex: before.endIndex - 1, endIndex: last.endIndex - 1 };
    } else if (blanks > 1) {
      // After a table (or at the doc start): keep the one Docs requires.
      const firstBlank = content[first]!;
      if (firstBlank.startIndex !== undefined && last.startIndex !== undefined) {
        range = { startIndex: firstBlank.startIndex, endIndex: last.startIndex };
      }
    }
    if (range && range.endIndex > range.startIndex) {
      requests.push({ deleteContentRange: { range } });
    }
  }
  return requests.reverse();
}

/**
 * Column widths for tables the push didn't rebuild (DECISIONS §81). A
 * table whose text is unchanged is never rewritten, so without this it
 * keeps whatever widths an older version (or a hand resize) gave it.
 * Style-only: one updateTableColumnProperties per differing column; no
 * text or comment is touched. Matches doc tables to markdown tables in
 * order — after the regions apply, the doc's tables ARE the markdown's.
 */
function widthReconcileRequests(
  doc: GDocDocument,
  readBlocks: { block: CanonicalBlock; startIndex: number }[],
  planned: number[][],
): GDocRequest[] {
  const byStart = new Map((doc.body?.content ?? []).map((el) => [el.startIndex, el]));
  const tables = readBlocks.filter((r) => r.block.kind === 'table');
  if (tables.length !== planned.length) return [];
  const requests: GDocRequest[] = [];
  tables.forEach((r, t) => {
    const props = byStart.get(r.startIndex)?.table?.tableStyle?.tableColumnProperties ?? [];
    const want = planned[t]!;
    if (props.length !== want.length) return;
    want.forEach((w, c) => {
      const have = props[c];
      if (have?.widthType === 'FIXED_WIDTH' && Math.abs((have.width?.magnitude ?? 0) - w) < 0.5) return;
      requests.push(...columnWidthRequests(r.startIndex, [w]).map((req) => {
        (req as { updateTableColumnProperties: { columnIndices: number[] } }).updateTableColumnProperties.columnIndices = [c];
        return req;
      }));
    });
  });
  return requests;
}

/**
 * Table chrome (reference.docx "Table" style, issue #17): borders and
 * padding, header row shading, zebra banding, pinned header. Cell-style
 * requests address cells by table position, not text index — safe after
 * fills in the same batch. Shared by the fill and the in-place patch
 * (§84), where inserted or reordered rows need the banding redone.
 */
export function tableChromeRequests(tableStartIndex: number, rowCount: number, columns: number): GDocRequest[] {
  const tStart = { index: tableStartIndex };
  const cellRequests: GDocRequest[] = [];
  const borderSide = {
    width: { magnitude: TABLE_STYLE.border.widthPt, unit: 'PT' },
    dashStyle: 'SOLID',
    color: rgb(TABLE_STYLE.border.colorHex),
  };
  const cellRange = (rowIndex: number, rowSpan: number) => ({
    tableCellLocation: { tableStartLocation: tStart, rowIndex, columnIndex: 0 },
    rowSpan,
    columnSpan: columns,
  });
  // Whole table: borders + padding.
  cellRequests.push({
    updateTableCellStyle: {
      tableRange: cellRange(0, rowCount),
      tableCellStyle: {
        borderTop: borderSide,
        borderBottom: borderSide,
        borderLeft: borderSide,
        borderRight: borderSide,
        paddingTop: { magnitude: TABLE_STYLE.padding.topPt, unit: 'PT' },
        paddingBottom: { magnitude: TABLE_STYLE.padding.bottomPt, unit: 'PT' },
        paddingLeft: { magnitude: TABLE_STYLE.padding.leftPt, unit: 'PT' },
        paddingRight: { magnitude: TABLE_STYLE.padding.rightPt, unit: 'PT' },
      },
      fields:
        'borderTop,borderBottom,borderLeft,borderRight,paddingTop,paddingBottom,paddingLeft,paddingRight',
    },
  });
  // Header row: background, heavier bottom border, bottom-aligned.
  cellRequests.push({
    updateTableCellStyle: {
      tableRange: cellRange(0, 1),
      tableCellStyle: {
        backgroundColor: rgb(TABLE_STYLE.header.backgroundHex),
        borderBottom: {
          width: { magnitude: TABLE_STYLE.header.bottomBorder.widthPt, unit: 'PT' },
          dashStyle: 'SOLID',
          color: rgb(TABLE_STYLE.header.bottomBorder.colorHex),
        },
        contentAlignment: 'BOTTOM',
      },
      fields: 'backgroundColor,borderBottom,contentAlignment',
    },
  });
  // Zebra striping on body rows: first body row shaded, alternating.
  for (let r = 1; r < rowCount; r++) {
    cellRequests.push({
      updateTableCellStyle: {
        tableRange: cellRange(r, 1),
        tableCellStyle: {
          backgroundColor: (r - 1) % 2 === 0 ? rgb(TABLE_STYLE.bandHex) : rgb('FFFFFF'),
        },
        fields: 'backgroundColor',
      },
    });
  }
  // Headers repeat across page breaks.
  cellRequests.push({
    pinTableHeaderRows: { tableStartLocation: tStart, pinnedHeaderRowsCount: 1 },
  });
  return cellRequests;
}

/** A cell's text as the doc holds it, without the cell's final newline. */
function docCellText(cell: { content?: GDocStructuralElement[] }): string {
  let text = '';
  for (const inner of cell.content ?? []) {
    for (const el of inner.paragraph?.elements ?? []) {
      // Inline objects and chips are one index unit with no textRun.
      text += el.textRun?.content ?? '\uFFFC';
    }
  }
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

/** The `ordinal`-th markdown-level table in the doc (callouts excluded). */
async function locateTable(
  client: DocsClient,
  docId: string,
  ordinal: number,
): Promise<{ doc: GDocDocument; el: GDocStructuralElement } | null> {
  const doc = await client.getDocument(docId);
  const read = docToBlocks(doc, parseDocMeta(doc).consumedElements).filter((r) => r.block.kind === 'table');
  const start = read[ordinal]?.startIndex;
  const el = (doc.body?.content ?? []).find((e) => e.table && e.startIndex === start);
  return el ? { doc, el } : null;
}

/** A table element's cells as the doc holds them: text and content range. */
interface DocTableCells {
  texts: string[][];
  starts: (number | undefined)[][];
  ends: (number | undefined)[][];
}

function readTableCells(el: GDocStructuralElement): DocTableCells {
  const rows = el.table?.tableRows ?? [];
  return {
    texts: rows.map((r) => (r.tableCells ?? []).map(docCellText)),
    starts: rows.map((r) => (r.tableCells ?? []).map((c) => c.content?.[0]?.startIndex)),
    ends: rows.map((r) => (r.tableCells ?? []).map((c) => c.content?.[c.content.length - 1]?.endIndex)),
  };
}

/**
 * Phase 1 of a patch: deletes from the end, then inserts in new order,
 * so each insert's reference row/column already matches the new table.
 */
function tableShapeRequests(tableStart: number, plan: TablePatchPlan): GDocRequest[] {
  const at = (rowIndex: number, columnIndex: number) => ({
    tableStartLocation: { index: tableStart },
    rowIndex,
    columnIndex,
  });
  return [
    ...[...plan.deleteCols].sort((a, b) => b - a).map((c) => ({ deleteTableColumn: { tableCellLocation: at(0, c) } })),
    ...[...plan.deleteRows].sort((a, b) => b - a).map((r) => ({ deleteTableRow: { tableCellLocation: at(r, 0) } })),
    ...[...plan.insertRows].sort((a, b) => a - b).map((r) => ({
      insertTableRow: { tableCellLocation: at(r - 1, 0), insertBelow: true },
    })),
    ...[...plan.insertCols].sort((a, b) => a - b).map((c) => ({
      insertTableColumn: c === 0
        ? { tableCellLocation: at(0, 0), insertRight: false }
        : { tableCellLocation: at(0, c - 1), insertRight: true },
    })),
  ];
}

/**
 * Phase 2: per-cell word diffs from `have` to `want` as splices, all in
 * reverse document order. `starts` are the cells' content starts in the
 * table as it stands once phase 1 has applied.
 */
function tableTextRequests(
  starts: (number | undefined)[][],
  have: string[][],
  want: string[][],
): GDocRequest[] {
  const text: { start: number; reqs: GDocRequest[] }[] = [];
  starts.forEach((row, r) =>
    row.forEach((start, c) => {
      const target = want[r]?.[c];
      if (start === undefined || target === undefined) return;
      const edits = textEdits(have[r]?.[c] ?? '', target);
      const reqs = [...edits].reverse().flatMap((e) => spliceRequests(start + e.at, e));
      if (reqs.length > 0) text.push({ start, reqs });
    }),
  );
  return text.sort((a, b) => b.start - a.start).flatMap((t) => t.reqs);
}

/**
 * Phase 3: styles from the markdown, every cell (style-only: anchors
 * are unaffected), paragraph style before text style (SI-2), then
 * chrome. `starts`/`ends` are the cells' content ranges once phase 2
 * has applied.
 */
function tableStyleRequests(
  tableStart: number,
  starts: (number | undefined)[][],
  ends: (number | undefined)[][],
  rows: InlineSpan[][][],
): GDocRequest[] {
  const style: GDocRequest[] = [];
  starts.forEach((row, r) =>
    row.forEach((start, c) => {
      const end = ends[r]?.[c];
      const spans = rows[r]?.[c];
      if (start === undefined || end === undefined || !spans) return;
      style.push({
        updateParagraphStyle: {
          range: { startIndex: start, endIndex: end },
          paragraphStyle: { namedStyleType: 'NORMAL_TEXT', alignment: shouldCenterColumn(rows, c) ? 'CENTER' : 'START' },
          fields: 'namedStyleType,alignment',
        },
      });
      style.push(...cellParagraphSpacing(start, spanText(spans)));
      style.push(...tableCellTextRequests(spans, start, r));
    }),
  );
  style.push(...tableChromeRequests(tableStart, rows.length, rows[0]?.length ?? 1));
  return style;
}

/**
 * Patch a table in place to match `rows` (issue #26, DECISIONS §84) as
 * ONE request list against the read snapshot (§89): shape, then text,
 * then styles, then the column widths the markdown plans for it. The
 * cell indices each phase needs are predicted with `cellLayout` instead
 * of read back between phases. That needs the table's layout to be the
 * plain one `cellLayout` describes — rectangular, every cell nothing
 * but text — so the snapshot is checked against the prediction first;
 * null means it isn't, and the caller patches by reads instead.
 *
 * The requests are the same ones the three-batch version sends, in the
 * same order; only the index source differs. Nothing outside the table
 * moves until the text phase, and that only shifts what follows the
 * table, so it fits the reverse-document-order sweep like a splice.
 */
function tablePatchRequests(
  el: GDocStructuralElement,
  rows: InlineSpan[][][],
  widths: number[] | undefined,
): GDocRequest[] | null {
  const tableStart = el.startIndex;
  if (tableStart === undefined || el.endIndex === undefined) return null;
  const read = readTableCells(el);
  const cols = read.texts[0]?.length ?? 0;
  if (cols === 0 || read.texts.some((r) => r.length !== cols)) return null;
  const lengths = (texts: string[][]) => texts.map((r) => r.map((t) => t.length + 1));
  const now = cellLayout(tableStart, lengths(read.texts));
  const holds =
    now.end === el.endIndex &&
    now.starts.every((row, r) =>
      row.every((s, c) => read.starts[r]![c] === s && read.ends[r]![c] === s + read.texts[r]![c]!.length + 1),
    );
  if (!holds) return null;

  const newCells = rows.map((r) => r.map((c) => spanText(c)));
  const plan = planTablePatch(read.texts, newCells);
  // After the shape: kept cells keep their text, new cells are empty.
  const shaped = plan.source.map((row) => row.map((s) => (s ? read.texts[s.row]![s.col]! : '')));
  const shapedStarts = cellLayout(tableStart, lengths(shaped)).starts;
  // After the text: each cell holds its target (a ragged markdown row
  // leaves the cells past its end as they were).
  const final = shaped.map((row, r) => row.map((t, c) => newCells[r]?.[c] ?? t));
  const finalStarts = cellLayout(tableStart, lengths(final)).starts;
  const finalEnds = finalStarts.map((row, r) => row.map((s, c) => s + final[r]![c]!.length + 1));

  // Widths: what the end-of-push reconcile (§81) would otherwise send
  // in a write of its own. Any column added or removed resets them all.
  const widthReqs: GDocRequest[] = [];
  if (widths && widths.length === (rows[0]?.length ?? 0)) {
    const props = el.table?.tableStyle?.tableColumnProperties ?? [];
    const reshaped = plan.deleteCols.length > 0 || plan.insertCols.length > 0;
    columnWidthRequests(tableStart, widths).forEach((req, c) => {
      const from = plan.source[0]?.[c]?.col;
      const have = from === undefined ? undefined : props[from];
      const same =
        !reshaped && have?.widthType === 'FIXED_WIDTH' && Math.abs((have.width?.magnitude ?? 0) - widths[c]!) < 0.5;
      if (!same) widthReqs.push(req);
    });
  }
  return [
    ...tableShapeRequests(tableStart, plan),
    ...tableTextRequests(shapedStarts, shaped, newCells),
    ...tableStyleRequests(tableStart, finalStarts, finalEnds, rows),
    ...widthReqs,
  ];
}

/**
 * The same patch with a read-back between phases: the fallback for a
 * table whose layout `tablePatchRequests` can't predict (merged cells,
 * anything but text in a cell). Returns the write requests sent.
 */
async function patchTableByReads(
  client: DocsClient,
  docId: string,
  ordinal: number,
  rows: InlineSpan[][][],
): Promise<number> {
  let found = await locateTable(client, docId, ordinal);
  if (!found || found.el.startIndex === undefined) throw new Error(`table ${ordinal} not found for patching`);
  const tableStart = found.el.startIndex;
  const newCells = rows.map((r) => r.map((c) => spanText(c)));
  const plan = planTablePatch(readTableCells(found.el).texts, newCells);
  let written = 0;

  const shape = tableShapeRequests(tableStart, plan);
  if (shape.length > 0) {
    await client.batchUpdate(docId, shape, found.doc.revisionId);
    written += shape.length;
    found = await locateTable(client, docId, ordinal);
    if (!found) throw new Error(`table ${ordinal} lost while patching its shape`);
  }

  const shaped = readTableCells(found.el);
  const text = tableTextRequests(shaped.starts, shaped.texts, newCells);
  if (text.length > 0) {
    await client.batchUpdate(docId, text, found.doc.revisionId);
    written += text.length;
    found = await locateTable(client, docId, ordinal);
    if (!found) throw new Error(`table ${ordinal} lost while patching its text`);
  }

  const final = readTableCells(found.el);
  const style = tableStyleRequests(tableStart, final.starts, final.ends, rows);
  await client.batchUpdate(docId, style, found.doc.revisionId);
  written += style.length;
  return written;
}

/**
 * The doc's text over a block's range, paragraphs joined by '\n',
 * without the block's final newline. Null when the range holds anything
 * but plain text runs (chips, inline images): those are one index unit
 * in the doc but not in the markdown, so a text diff can't address them.
 */
function docBlockText(doc: GDocDocument, start: number, end: number): string | null {
  let text = '';
  for (const el of doc.body?.content ?? []) {
    if ((el.startIndex ?? -1) < start || (el.endIndex ?? 0) > end) continue;
    if (!el.paragraph) return null;
    for (const run of el.paragraph.elements ?? []) {
      if (run.textRun?.content === undefined) return null;
      text += run.textRun.content;
    }
  }
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

const PROSE_KINDS = new Set(['paragraph', 'heading', 'blockquote']);

/**
 * An edited paragraph, heading or quote that can be spliced in place
 * (§85): its old text read from the doc, the word edits to the new text.
 * Null keeps the old delete+rebuild: chips or images on either side, or
 * a quote gaining or losing paragraphs (its inner/edge spacing differs).
 */
function prosePlan(
  doc: GDocDocument,
  read: { startIndex: number; endIndex: number },
  oldBlock: CanonicalBlock,
  newBlock: CanonicalBlock,
): { start: number; edits: TextEdit[] } | null {
  if (!PROSE_KINDS.has(oldBlock.kind) || oldBlock.kind !== newBlock.kind) return null;
  if (oldBlock.kind === 'heading' && newBlock.kind === 'heading' && oldBlock.level !== newBlock.level) return null;
  const spans = (newBlock as { spans: InlineSpan[] }).spans;
  if (spans.some((sp) => sp.chip || sp.image)) return null;
  const oldText = docBlockText(doc, read.startIndex, read.endIndex);
  if (oldText === null) return null;
  const newText = spanText(spans);
  if (oldBlock.kind === 'blockquote' && oldText.split('\n').length !== newText.split('\n').length) return null;
  return { start: read.startIndex, edits: textEdits(oldText, newText) };
}

/**
 * 6pt above each paragraph after the first in a cell (§87): a `<br><br>`
 * paragraph break should read as one, not as a bare line break. `start`
 * is the cell's first index, `text` its content (paragraphs joined by
 * '\n'). Run after any namedStyleType change, which resets spacing.
 */
function cellParagraphSpacing(start: number, text: string): GDocRequest[] {
  const out: GDocRequest[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n') continue;
    out.push({
      updateParagraphStyle: {
        range: { startIndex: start + i + 1, endIndex: start + i + 2 },
        paragraphStyle: { spaceAbove: { magnitude: CELL_PARAGRAPH_GAP_PT, unit: 'PT' } },
        fields: 'spaceAbove',
      },
    });
  }
  return out;
}

function nthTable(doc: GDocDocument, n: number): GDocStructuralElement | null {
  let seen = 0;
  for (const el of doc.body?.content ?? []) {
    if (el.table) {
      if (seen === n) return el;
      seen++;
    }
  }
  return null;
}

/**
 * Insert `blocks` at `insertAt`. Splits at tables: text segments go
 * through buildSegment; each table is inserted empty, located by
 * read-back, filled in reverse cell order with explicit styles (SI-2).
 * Returns the number of write requests sent.
 */
interface ApplyOptions {
  tablesBefore: number;
  /** The final segment ends at the doc end (issue #24). */
  omitTrailingNewline?: boolean;
  /** Pre-planned (possibly pooled) widths for the tables in `blocks`, in order. */
  tableWidths?: number[][];
  /** Staged images by markdown src. */
  images?: Map<string, StagedImage | null>;
  /** Widest a table may span (paged vs pageless — widths.ts). */
  tableBudgetPt?: number;
  /**
   * The character at insertAt-1 is the newline of a paragraph that
   * precedes this region in the doc, so a leading table may absorb it
   * instead of leaving a blank line above itself.
   */
  absorbLeadingNewline?: boolean;
  /**
   * Requests to send at the head of this call's first batchUpdate
   * (§89): writes the caller planned against the same snapshot that
   * nothing here depends on reading back.
   */
  lead?: GDocRequest[];
}

/** Stage every image block's source: URLs fetched-to-measure; local
 * files batched through the temp-docx stager when one is provided. */
async function stageImages(
  blocks: CanonicalBlock[],
  baseDir: string,
  stager?: LocalImageStager,
): Promise<Map<string, StagedImage | null>> {
  const images = new Map<string, StagedImage | null>();
  const localBySrc = new Map<string, string>(); // src → resolved path
  const srcs: string[] = [];
  for (const block of blocks) {
    if (block.kind === 'image') srcs.push(block.src);
    // Inline-image spans (issue #23) in span-bearing blocks.
    const spanLists =
      block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'blockquote'
        ? [block.spans]
        : block.kind === 'list'
          ? block.items.map((i) => i.spans)
          : block.kind === 'table'
            ? block.rows.flat()
            : [];
    for (const spans of spanLists) {
      for (const sp of spans) if (sp.image) srcs.push(sp.image.src);
    }
  }
  for (const src of srcs) {
    if (images.has(src)) continue;
    const source = resolveImageSource(src, baseDir);
    if (source?.kind === 'file' && stager) {
      images.set(src, null); // placeholder until batch staging
      localBySrc.set(src, source.path);
    } else {
      images.set(src, await stageImage(source));
    }
  }
  if (stager && localBySrc.size > 0) {
    const staged = await stager([...new Set(localBySrc.values())]);
    for (const [src, path] of localBySrc) {
      images.set(src, staged.get(path) ?? null);
    }
  }
  return images;
}

async function applyBlocksAt(
  client: DocsClient,
  docId: string,
  blocks: CanonicalBlock[],
  insertAt: number,
  opts: ApplyOptions,
): Promise<number> {
  let written = 0;
  let cursor = insertAt;
  let tableOrdinal = opts.tablesBefore;
  let widthIdx = 0;
  let afterTable = false;
  // True when the character at cursor-1 is a paragraph's trailing
  // newline — one THIS call just wrote, or (absorbLeadingNewline) the
  // paragraph before the region. Inserting a table there lets the
  // auto-inserted newline terminate that paragraph instead of leaving
  // a literal empty line above the table (issue #63; the API forbids
  // deleting that newline after the fact). Any block kind: the old
  // newline, left after the table in the absorbed block's style, is
  // deleted on read-back (leftoverNewlineRequests) — §56 kept this to
  // plain paragraphs only because the leftover used to stay.
  let absorbableNewline = opts.absorbLeadingNewline ?? false;
  let pending: CanonicalBlock[] = [];
  // Requests the caller queued for this call's first write (§89). Every
  // first write here is planned without a read, so it can carry them.
  let lead = opts.lead ?? [];
  const write = async (requests: GDocRequest[], revision?: string): Promise<void> => {
    const all = lead.length > 0 ? [...lead, ...requests] : requests;
    lead = [];
    await client.batchUpdate(docId, all, revision);
    written += all.length;
  };

  const flush = async (): Promise<void> => {
    if (pending.length === 0) return;
    // The paragraph after a table carries the table's bottom gap —
    // tables themselves can't hold spacing (style-review feedback).
    const segment = buildSegment(pending, cursor, {
      leadingSpaceAbovePt: afterTable ? BLOCK_GAP_PT : undefined,
      images: opts.images,
      omitTrailingNewline: opts.omitTrailingNewline && flushedFinal,
    });
    afterTable = false;
    const revision = await revisionOf(client, docId);
    await write(segment.requests, revision);
    cursor += segment.insertedLength;
    absorbableNewline = segment.insertedLength > 0 && !(opts.omitTrailingNewline && flushedFinal);
    pending = [];
  };

  let flushedFinal = false;
  for (const block of blocks) {
    if (block.kind === 'callout') {
      await flush();
      const stacked = afterTable; // table→table: the separator is mandatory
      const chrome = CALLOUTS[block.type] ?? CALLOUTS.info!;
      const revision0 = await revisionOf(client, docId);
      const calloutAbsorbed = absorbableNewline;
      const calloutInsertAt = calloutAbsorbed ? cursor - 1 : cursor;
      absorbableNewline = false;
      await write([{ insertTable: { rows: 1, columns: 1, location: { index: calloutInsertAt } } }], revision0);
      const doc0 = await client.getDocument(docId);
      const tableEl = nthTable(doc0, tableOrdinal);
      tableOrdinal++;
      const cellStart = tableEl?.table?.tableRows?.[0]?.tableCells?.[0]?.content?.[0]?.startIndex;
      if (cellStart === undefined || tableEl?.startIndex === undefined) {
        throw new Error('inserted callout table not found on read-back');
      }
      // Clear the absorbed newline first: it sits past the cell, so the
      // cell indices read above stay valid.
      if (calloutAbsorbed) {
        const leftover = leftoverNewlineRequests(doc0, tableEl);
        if (leftover.length > 0) {
          await write(leftover, doc0.revisionId);
        }
      }
      // Title paragraph: bold, accent-colored (no emoji — the tint is
      // the type signal; DECISIONS §56). Default title = type name.
      const titleSpans: InlineSpan[] =
        block.title.length > 0
          ? block.title.map((sp) => ({ ...sp, bold: true }))
          : [{ text: calloutTitleFor(block.type), bold: true }];
      const titleLen = titleSpans.reduce((n, sp) => n + sp.text.length, 0);
      const innerBlocks: CanonicalBlock[] = [
        { kind: 'paragraph', spans: titleSpans },
        ...block.body,
      ];
      // omitTrailingNewline: the cell's own final paragraph absorbs the
      // last block — no stray blank line at the box bottom (issue #63).
      const segment = buildSegment(innerBlocks, cellStart, {
        images: opts.images,
        omitTrailingNewline: true,
      });
      await write(segment.requests, await revisionOf(client, docId));
      // Cell spacing bookends (beta feedback): 4pt above the first
      // paragraph and 4pt below the last, replacing the body default
      // 10pt after-spacing that made the box bottom-heavy. Middle
      // paragraphs keep their normal 10pt gaps. One-char ranges pick
      // the paragraph without touching namedStyleType (SI-2).
      const cellEnd = cellStart + segment.insertedLength;
      const spacingRequests: GDocRequest[] = [
        {
          updateParagraphStyle: {
            range: { startIndex: cellStart, endIndex: cellStart + 1 },
            paragraphStyle: { spaceAbove: { magnitude: 4, unit: 'PT' } },
            fields: 'spaceAbove',
          },
        },
        {
          updateParagraphStyle: {
            range: { startIndex: Math.max(cellEnd - 1, cellStart), endIndex: cellEnd },
            paragraphStyle: { spaceBelow: { magnitude: 4, unit: 'PT' } },
            fields: 'spaceBelow',
          },
        },
      ];
      if (titleLen > 0) {
        spacingRequests.push({
          updateTextStyle: {
            range: { startIndex: cellStart, endIndex: cellStart + titleLen },
            textStyle: { foregroundColor: rgb(chrome.accentHex) },
            fields: 'foregroundColor',
          },
        });
      }
      await write(spacingRequests);
      // Chrome: tint, padding, accent left border, full page width.
      const tStart = { index: tableEl.startIndex };
      const border = {
        width: { magnitude: 0, unit: 'PT' },
        dashStyle: 'SOLID',
        color: rgb(chrome.tintHex),
      };
      const accentBorder = {
        width: { magnitude: 3, unit: 'PT' },
        dashStyle: 'SOLID',
        color: rgb(chrome.accentHex),
      };
      const chromeRequests: GDocRequest[] = [
        {
          updateTableCellStyle: {
            tableRange: {
              tableCellLocation: { tableStartLocation: tStart, rowIndex: 0, columnIndex: 0 },
              rowSpan: 1,
              columnSpan: 1,
            },
            tableCellStyle: {
              backgroundColor: rgb(chrome.tintHex),
              borderTop: border,
              borderBottom: border,
              borderLeft: accentBorder,
              borderRight: border,
              paddingTop: { magnitude: 6, unit: 'PT' },
              paddingBottom: { magnitude: 6, unit: 'PT' },
              paddingLeft: { magnitude: 10, unit: 'PT' },
              paddingRight: { magnitude: 10, unit: 'PT' },
            },
            fields:
              'backgroundColor,borderTop,borderBottom,borderLeft,borderRight,paddingTop,paddingBottom,paddingLeft,paddingRight',
          },
        },
        ...columnWidthRequests(tableEl.startIndex, [468]),
        ...(stacked ? shrinkSeparatorRequests(tableEl.startIndex) : []),
      ];
      await write(chromeRequests, undefined);
      const after = await client.getDocument(docId);
      const filled = nthTable(after, tableOrdinal - 1);
      cursor = filled?.endIndex ?? cursor;
      afterTable = true;
      continue;
    }
    if (block.kind !== 'table') {
      pending.push(block);
      continue;
    }
    await flush();
    const tableStacked = afterTable;
    const rows = block.rows.length;
    const columns = block.rows[0]?.length ?? 1;
    const tableAbsorbed = absorbableNewline;
    const tableInsertAt = tableAbsorbed ? cursor - 1 : cursor;
    absorbableNewline = false;
    const revision = await revisionOf(client, docId);
    await write([{ insertTable: { rows, columns, location: { index: tableInsertAt } } }], revision);

    // Locate the just-inserted table and fill cells in reverse order.
    const doc = await client.getDocument(docId);
    const table = nthTable(doc, tableOrdinal);
    tableOrdinal++;
    if (!table?.table?.tableRows) throw new Error('inserted table not found on read-back');
    // Leftover newline cleanup goes first: it lies past every cell.
    const cellRequests: GDocRequest[] = tableAbsorbed ? leftoverNewlineRequests(doc, table) : [];
    const cells: { index: number; spans: InlineSpan[]; col: number; row: number }[] = [];
    table.table.tableRows.forEach((row, r) => {
      row.tableCells?.forEach((cell, c) => {
        const start = cell.content?.[0]?.startIndex;
        const spans = block.rows[r]?.[c];
        if (start !== undefined && spans && spanText(spans).length > 0) {
          cells.push({ index: start, spans, col: c, row: r });
        }
      });
    });
    const planned = opts.tableWidths?.[widthIdx++];
    const widths =
      planned && planned.length > 0 ? planned : planColumnWidths(block.rows, opts.tableBudgetPt);
    // Reverse document order, with each cell's fill IMMEDIATELY
    // followed by its style requests: a cell's ranges are only valid
    // before earlier-position fills execute (SI-2 caught the phased
    // version applying styles against already-shifted indices).
    cells.sort((a, b) => b.index - a.index);
    for (const cell of cells) {
      const text = spanText(cell.spans);
      cellRequests.push({ insertText: { location: { index: cell.index }, text } });
      // Paragraph style FIRST: applying namedStyleType re-applies the
      // named style's text properties, wiping run-level overrides —
      // text styles must come after (SI-2 caught the inverted order;
      // same rule as buildSegment's phase ordering).
      cellRequests.push({
        updateParagraphStyle: {
          range: { startIndex: cell.index, endIndex: cell.index + text.length },
          paragraphStyle: {
            namedStyleType: 'NORMAL_TEXT',
            // SI-4: single-glyph columns center their cells.
            alignment: shouldCenterColumn(block.rows, cell.col) ? 'CENTER' : 'START',
          },
          fields: 'namedStyleType,alignment',
        },
      });
      cellRequests.push(...cellParagraphSpacing(cell.index, text));
      // Lesson 4 / SI-2: explicit body look on cell text (not a bare
      // reset — that clears to the named-style default, not Roboto),
      // then inline styles, links included. Shared with the restyle
      // path so the two can't disagree about what a cell looks like.
      cellRequests.push(...tableCellTextRequests(cell.spans, cell.index, cell.row));
    }
    // Table chrome (reference.docx "Table" style, issue #17). Cell-style
    // requests address cells by table position, not text index — safe
    // after fills in the same batch.
    if (table.startIndex !== undefined) {
      cellRequests.push(
        ...tableChromeRequests(table.startIndex, block.rows.length, block.rows[0]?.length ?? 1),
      );
      // Reference column sizing (doc-tools conventions.md @ ad145b3).
      cellRequests.push(...columnWidthRequests(table.startIndex, widths));
      if (tableStacked) cellRequests.push(...shrinkSeparatorRequests(table.startIndex));
    }
    if (cellRequests.length > 0) {
      await write(cellRequests, doc.revisionId);
    }
    // Re-read for the post-fill end of the table.
    const after = await client.getDocument(docId);
    const filled = nthTable(after, tableOrdinal - 1);
    cursor = filled?.endIndex ?? cursor;
    afterTable = true;
  }
  flushedFinal = true;
  await flush();
  if (lead.length > 0) await write([], await revisionOf(client, docId));
  return written;
}

export interface SyncOptions {
  /** Set the created doc to pageless mode (default true; create only). */
  pageless?: boolean;
  /** Directory for resolving relative image paths in the markdown. */
  baseDir?: string;
  /** Stages local image files (the temp-docx trick — images.makeDocxStager). */
  imageStager?: LocalImageStager;
}

export async function createFromMarkdown(
  client: DocsClient,
  title: string,
  markdown: string,
  options?: SyncOptions,
): Promise<{ documentId: string; requestsSent: number }> {
  const { documentId } = await client.createDocument(title);
  const { meta, blocks } = mdToCanonicalWithMeta(markdown);
  let requestsSent = 0;
  let contentStart = 1;
  // Pageless by default (issue #53/#54): reference-tool behavior; the
  // mode is set once at creation and never touched on update (the user
  // may flip it deliberately). It and the meta block ride on the first
  // content write (§89): neither depends on reading anything back.
  const lead: GDocRequest[] = [];
  if (options?.pageless !== false) {
    lead.push({
      updateDocumentStyle: {
        documentStyle: { documentFormat: { documentMode: 'PAGELESS' } },
        fields: 'documentFormat',
      },
    });
  }
  if (hasMeta(meta)) {
    const built = buildMetaRequests(meta, 1);
    lead.push(...built.requests);
    contentStart += built.length;
  }
  const tableBudgetPt = options?.pageless !== false ? PAGELESS_TABLE_WIDTH_PT : PAGE_WIDTH_PT;
  const tableWidths = planDocumentWidths(
    blocks.filter((b) => b.kind === 'table').map((b) => (b as { rows: InlineSpan[][][] }).rows),
    tableBudgetPt,
  );
  const images = await stageImages(blocks, options?.baseDir ?? '', options?.imageStager);
  requestsSent += await applyBlocksAt(client, documentId, blocks, contentStart, {
    tablesBefore: 0,
    tableWidths,
    tableBudgetPt,
    images,
    lead,
  });
  return { documentId, requestsSent };
}

export interface UpdatePlan {
  regions: number;
  /** Tables patched in place rather than rebuilt (§84). */
  tablePatches?: number;
  /** Styling-only blocks patched in place (comments untouched). */
  restyles?: number;
  requestsSent: number;
}

/**
 * Incremental update: read back, canonicalize both sides, diff, rebuild
 * only the changed regions (reverse order so earlier indices survive).
 * Identical content sends zero write requests — RT-1's contract.
 */
/**
 * Fetch path (the gfetch core): Doc → markdown. Reads the
 * original-text view — collaborators' pending suggestions are their
 * proposals, not document content.
 */
export interface FetchOptions {
  /** Existing file content whose unknown frontmatter keys must survive (issue #20). */
  preserveFrontmatterFrom?: string;
}

export async function fetchAsMarkdown(
  client: DocsClient,
  docId: string,
  fetchOpts?: FetchOptions,
): Promise<string> {
  // Refuse multi-tab docs rather than silently returning the first tab
  // (issue #22): callers use fetchTabs for those. Clients without tab
  // reads (the fake) skip the check.
  const withTabs = (
    client as DocsClient & { getDocumentWithTabs?: DocsClient['getDocument'] }
  ).getDocumentWithTabs;
  if (withTabs) {
    const tabbed = (await withTabs.call(client, docId)) as { tabs?: unknown[] };
    if ((tabbed.tabs?.length ?? 0) > 1) {
      throw new Error('Document has multiple tabs — use fetchTabs (CLI: fetch --tabs).');
    }
  }
  const doc = await client.getDocument(docId, 'PREVIEW_WITHOUT_SUGGESTIONS');
  const { meta, consumedElements } = parseDocMeta(doc);
  const body = serializeBlocks(docToBlocks(doc, consumedElements).map((r) => r.block));
  const preserve = fetchOpts?.preserveFrontmatterFrom
    ? splitFrontmatter(fetchOpts.preserveFrontmatterFrom).entries
    : undefined;
  return emitFrontmatter(meta, preserve) + body;
}

export async function updateFromMarkdown(
  client: DocsClient,
  docId: string,
  markdown: string,
  options?: SyncOptions,
): Promise<UpdatePlan> {
  let doc = await client.getDocument(docId);
  // Pending suggestions poison both diff and indices: the original-text
  // view diffs correctly but its indices don't match the stored content
  // batchUpdate writes against; the inline view has usable indices but
  // would diff collaborators' suggestions as document text and destroy
  // them. v1 policy (spec: unpinned behavior): refuse, cleanly.
  if (hasPendingSuggestions(doc)) {
    throw new Error(
      'Document has pending suggested edits — resolve them in Google Docs (or pull first) before pushing.',
    );
  }
  // Clear stray blank lines above tables before diffing (§81): they are
  // invisible to the reader, so the diff can't see them, and they defeat
  // the region absorb below (the block before a region must end exactly
  // where the region starts).
  let requestsSent = 0;
  const blankCleanup = blankBeforeTableRequests(doc);
  if (blankCleanup.length > 0) {
    await client.batchUpdate(docId, blankCleanup, doc.revisionId);
    requestsSent += blankCleanup.length;
    doc = await client.getDocument(docId);
  }
  const docMeta = parseDocMeta(doc);
  const readBlocks = docToBlocks(doc, docMeta.consumedElements);
  const { meta: mdMeta, blocks: mdBlocks } = mdToCanonicalWithMeta(markdown);
  const metaChanged = !metaEquals(mdMeta, docMeta.meta);
  const ops = diffBlocks(readBlocks.map((r) => r.block), mdBlocks);
  // Prose edits that can be spliced in place (§85) stay out of the
  // regions, like table patches (§84); the rest rebuild as before.
  const splices = new Map<DiffOp, { start: number; edits: TextEdit[]; block: CanonicalBlock }>();
  for (const op of ops) {
    if (op.op !== 'modify') continue;
    const plan = prosePlan(doc, readBlocks[op.oldIndex]!, op.oldBlock, op.newBlock);
    if (plan) splices.set(op, { ...plan, block: op.newBlock });
  }
  const regions = planRegions(ops, (op) => isTablePatch(op) || splices.has(op));
  const restyles = ops.filter((op) => op.op === 'restyle');

  const endIndex = docEndIndex(doc);

  // Writes planned against the snapshot wait here and go out together
  // (§89). Everything below runs in reverse document order, so a request
  // planned from snapshot indices stays valid whatever was queued ahead
  // of it; a batch applies its requests in order, exactly as separate
  // batches would. The queue goes out ahead of a region's rebuild (as
  // the lead of its first write), ahead of a table that has to be
  // patched by reads, and at the end.
  let queue: GDocRequest[] = [];
  let wrote = false; // anything sent since `doc` was read
  const sendQueue = async (): Promise<void> => {
    if (queue.length === 0) return;
    const reqs = queue;
    queue = [];
    await client.batchUpdate(docId, reqs, wrote ? await revisionOf(client, docId) : doc.revisionId);
    requestsSent += reqs.length;
    wrote = true;
  };

  // Restyles FIRST: pure style patches against read-snapshot indices,
  // valid before any region edit moves content. No deletes → comments
  // anchored in these blocks cannot be orphaned.
  if (restyles.length > 0) {
    for (const op of restyles) {
      if (op.op !== 'restyle') continue;
      const rb = readBlocks[op.oldIndex]!;
      if (op.block.kind === 'list' && rb.items) {
        queue.push(...restyleListRequests(op.block, rb.items));
      } else if (op.block.kind === 'table' && rb.cells) {
        queue.push(...restyleTableRequests(op.block, rb.cells));
      } else {
        queue.push(...restyleRequests(op.block, rb.startIndex));
      }
    }
  }
  // Pooling context is the whole markdown document: plan widths for all
  // md tables up front, then hand each region its slice (forward order).
  const mdTables = mdBlocks.filter((b) => b.kind === 'table');
  // The mode is the doc's, not the push default: the user may have
  // flipped it, and a paged doc's tables must still fit the page.
  const tableBudgetPt =
    doc.documentStyle?.documentFormat?.documentMode === 'PAGELESS'
      ? PAGELESS_TABLE_WIDTH_PT
      : PAGE_WIDTH_PT;
  const allWidths = planDocumentWidths(
    mdTables.map((b) => (b as { rows: InlineSpan[][][] }).rows),
    tableBudgetPt,
  );
  // Region blocks are references into mdBlocks, so widths map by identity.
  const widthByTable = new Map(mdTables.map((t, i) => [t, allWidths[i]!]));
  // Changed tables are patched in place (§84), kept out of the regions.
  const mdTableOrdinal = (newIndex: number) =>
    mdBlocks.slice(0, newIndex).filter((b) => b.kind === 'table').length;
  const tablePatches = ops.filter(
    (op): op is Extract<typeof op, { op: 'modify' }> =>
      op.op === 'modify' && op.oldBlock.kind === 'table' && op.newBlock.kind === 'table',
  );
  // Reverse document order, regions, prose splices and table patches
  // interleaved: later edits never shift earlier indices, so every
  // snapshot index holds. On a tie (an insert before block k, a splice
  // or patch of block k) block k goes first, keeping inserted blocks
  // ahead of its text.
  type Splice = { start: number; edits: TextEdit[]; block: CanonicalBlock };
  type Patch = Extract<DiffOp, { op: 'modify' }>;
  const work: ({ at: number; region: (typeof regions)[number] } | { at: number; splice: Splice } | { at: number; patch: Patch })[] = [
    ...regions.map((region) => ({ at: region.oldEnd > region.oldStart ? region.oldStart : region.insertBeforeOld, region })),
    ...[...splices.entries()].map(([op, splice]) => ({ at: (op as { oldIndex: number }).oldIndex + 0.5, splice })),
    ...tablePatches.map((patch) => ({ at: patch.oldIndex + 0.5, patch })),
  ].sort((a, b) => b.at - a.at);
  for (const item of work) {
    if ('splice' in item) {
      const { start, edits, block } = item.splice;
      queue.push(
        ...[...edits].reverse().flatMap((e) => spliceRequests(start + e.at, e)),
        ...restyleRequests(block, start),
      );
      continue;
    }
    if ('patch' in item) {
      const op = item.patch;
      const rows = (op.newBlock as { rows: InlineSpan[][][] }).rows;
      const start = readBlocks[op.oldIndex]!.startIndex;
      const el = (doc.body?.content ?? []).find((e) => e.table && e.startIndex === start);
      const reqs = el ? tablePatchRequests(el, rows, allWidths[mdTableOrdinal(op.newIndex)]) : null;
      if (reqs) {
        queue.push(...reqs);
      } else {
        // Nothing before this table has moved yet, so its ordinal among
        // the doc's tables is still the snapshot's.
        await sendQueue();
        const ordinal = readBlocks.slice(0, op.oldIndex).filter((r) => r.block.kind === 'table').length;
        requestsSent += await patchTableByReads(client, docId, ordinal, rows);
        wrote = true;
      }
      continue;
    }
    const region = item.region;
    let insertAt: number;
    // Regions touching the doc end swallow stray trailing paragraphs
    // and omit their own final newline (issue #24) — otherwise every
    // end-of-doc edit accumulates an empty paragraph.
    const touchesEnd =
      region.oldEnd === readBlocks.length &&
      region.blocks.length > 0 &&
      region.blocks[region.blocks.length - 1]!.kind !== 'table';
    // A region that ends directly above a table can't delete the newline
    // there: the API refuses the newline before a table (§56). Keep it and
    // let the rebuilt content end on it, like the doc-end case (§82).
    const nextIdx = region.oldEnd > region.oldStart ? region.oldEnd : region.insertBeforeOld;
    const next = readBlocks[nextIdx];
    const nextIsTable = next !== undefined && (next.block.kind === 'table' || next.block.kind === 'callout');
    const precedingBlock = (idx: number) => (idx >= 0 ? readBlocks[idx] : undefined);
    const isFlowBlock = (b: (typeof readBlocks)[number] | undefined) =>
      b !== undefined && b.block.kind !== 'table' && b.block.kind !== 'callout';
    let keepsTableNewline = false;
    if (region.oldEnd > region.oldStart) {
      const start = readBlocks[region.oldStart]!.startIndex;
      const blockEnd = readBlocks[region.oldEnd - 1]!.endIndex;
      const aboveTable = nextIsTable && blockEnd === next!.startIndex;
      let delStart = start;
      let end: number;
      if (aboveTable) {
        end = blockEnd - 1;
        const prev = precedingBlock(region.oldStart - 1);
        if (region.blocks.length === 0 && isFlowBlock(prev) && prev!.endIndex === start) {
          // Pure deletion: merge the block before into the kept newline
          // rather than leave a blank line above the table.
          delStart = start - 1;
        } else {
          keepsTableNewline = region.blocks.length > 0;
        }
      } else {
        // The final segment newline cannot be deleted (lesson 13).
        end = touchesEnd ? endIndex - 1 : Math.min(blockEnd, endIndex - 1);
      }
      if (end > delStart) {
        queue.push({ deleteContentRange: { range: { startIndex: delStart, endIndex: end } } });
      }
      insertAt = start;
    } else {
      insertAt =
        region.insertBeforeOld < readBlocks.length
          ? readBlocks[region.insertBeforeOld]!.startIndex
          : endIndex - 1;
      if (nextIsTable && region.blocks.length > 0) {
        const prev = precedingBlock(region.insertBeforeOld - 1);
        if (isFlowBlock(prev) && prev!.endIndex === insertAt) {
          // Split an empty paragraph off the block above and write into
          // it: text can't be inserted at a table's own start index.
          queue.push({ insertText: { location: { index: insertAt - 1 }, text: '\n' } });
        } else {
          // After another table (or at the doc start) the paragraph above
          // is the separator: write into it.
          insertAt -= 1;
        }
        keepsTableNewline = true;
      }
    }
    // The block just before the region, if it ends exactly where the
    // region starts, offers its newline to a leading table. Tables and
    // callouts end in a cell, not a newline; meta isn't in readBlocks,
    // so its indices (rebuilt last, from the snapshot) never shift.
    const precedingIdx = (region.oldEnd > region.oldStart ? region.oldStart : region.insertBeforeOld) - 1;
    const preceding = precedingIdx >= 0 ? readBlocks[precedingIdx] : undefined;
    const absorbLeadingNewline =
      preceding !== undefined &&
      preceding.endIndex === insertAt &&
      preceding.block.kind !== 'table' &&
      preceding.block.kind !== 'callout';
    const tablesBefore = readBlocks
      .slice(0, region.oldStart)
      .filter((r) => r.block.kind === 'table' || r.block.kind === 'callout').length;
    const widths = region.blocks
      .filter((b) => b.kind === 'table')
      .map((t) => widthByTable.get(t) ?? []);
    // A pure deletion leaves its delete queued; a rebuild takes the
    // queue as the lead of its first write.
    if (region.blocks.length === 0) continue;
    const images = await stageImages(region.blocks, options?.baseDir ?? '', options?.imageStager);
    const lead = queue;
    queue = [];
    requestsSent += await applyBlocksAt(client, docId, region.blocks, insertAt, {
      tablesBefore,
      tableWidths: widths,
      tableBudgetPt,
      images,
      omitTrailingNewline: touchesEnd || keepsTableNewline,
      absorbLeadingNewline,
      lead,
    });
    wrote = true;
  }

  // Meta last (it's the earliest region — content indices above stay
  // valid): UCHIP-2 replace-never-append — delete the existing block
  // and rebuild.
  if (metaChanged) {
    const requests: GDocRequest[] = [];
    if (docMeta.consumedElements > 0 && docMeta.endIndex > 1) {
      requests.push({
        deleteContentRange: { range: { startIndex: 1, endIndex: docMeta.endIndex } },
      });
    }
    if (hasMeta(mdMeta)) requests.push(...buildMetaRequests(mdMeta, 1).requests);
    queue.push(...requests);
  }
  await sendQueue();
  // Widths last, against a fresh read: tables the regions didn't rebuild
  // still carry whatever layout they had (§81).
  const settled = await client.getDocument(docId);
  const widthFixes = widthReconcileRequests(
    settled,
    docToBlocks(settled, parseDocMeta(settled).consumedElements),
    allWidths,
  );
  if (widthFixes.length > 0) {
    await client.batchUpdate(docId, widthFixes, settled.revisionId);
    requestsSent += widthFixes.length;
  }
  return {
    regions: regions.length + (metaChanged ? 1 : 0),
    restyles: restyles.length,
    ...(tablePatches.length > 0 ? { tablePatches: tablePatches.length } : {}),
    requestsSent,
  };
}
