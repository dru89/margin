/**
 * Fewer writes per push (DECISIONS §89): requests planned against the
 * read snapshot go out together instead of one batchUpdate each, and a
 * table patch predicts its cell indices instead of reading them back
 * between phases. The Docs quota is 60 writes/min/user, so the number
 * of batchUpdate calls, not of requests, is what a push spends.
 */
import { describe, expect, it } from 'vitest';
import { FakeDocsClient, type GDocDocument, type GDocStructuralElement } from '../src/gdoc.ts';
import { updateFromMarkdown } from '../src/sync.ts';
import { cellLayout } from '../src/tablepatch.ts';
import { PAGE_WIDTH_PT, planColumnWidths } from '../src/widths.ts';

type Req = Record<string, any>;

let at = 1;
const para = (text: string): GDocStructuralElement => {
  const el = {
    startIndex: at,
    endIndex: at + text.length + 1,
    paragraph: { elements: [{ textRun: { content: `${text}\n` } }], paragraphStyle: { namedStyleType: 'NORMAL_TEXT' } },
  };
  at += text.length + 1;
  return el;
};
const table = (rows: string[][], widths?: number[]): GDocStructuralElement => {
  const start = at;
  at += 1;
  const tableRows = rows.map((r) => {
    at += 1;
    return {
      tableCells: r.map((text) => {
        at += 1;
        const s = at;
        at += text.length + 1;
        return { content: [{ startIndex: s, endIndex: at, paragraph: { elements: [{ textRun: { content: `${text}\n` } }], paragraphStyle: { namedStyleType: 'NORMAL_TEXT' } } }] };
      }),
    };
  });
  return {
    startIndex: start,
    endIndex: (at += 1),
    table: {
      rows: rows.length,
      columns: rows[0]!.length,
      tableRows,
      ...(widths ? { tableStyle: { tableColumnProperties: widths.map((w) => ({ widthType: 'FIXED_WIDTH', width: { magnitude: w } })) } } : {}),
    },
  } as GDocStructuralElement;
};
const docOf = (...els: (() => GDocStructuralElement)[]): GDocDocument => {
  at = 1;
  return { documentId: 'fake-doc', revisionId: 'rev-1', body: { content: els.map((f) => f()) } };
};
const widthsFor = (rows: string[][]) =>
  planColumnWidths(rows.map((r) => r.map((text) => [{ text }])), PAGE_WIDTH_PT);

describe('cellLayout matches what the API reports (§89)', () => {
  // Read back from a live doc: a 3×3 table inserted at index 7.
  it('an empty table', () => {
    expect(cellLayout(8, [[1, 1, 1], [1, 1, 1], [1, 1, 1]])).toEqual({
      starts: [[11, 13, 15], [18, 20, 22], [25, 27, 29]],
      end: 31,
    });
  });

  it('filled cells, one holding two paragraphs', () => {
    expect(cellLayout(8, [[6, 7, 8], [7, 10, 9], [8, 9, 10]])).toEqual({
      starts: [[11, 18, 26], [36, 44, 55], [66, 75, 85]],
      end: 96,
    });
  });

  it('after deleting a row and a column and inserting both (new cells are empty)', () => {
    expect(cellLayout(8, [[1, 6, 1, 7], [1, 1, 1, 1], [1, 7, 1, 10]])).toEqual({
      starts: [[11, 13, 20, 22], [31, 33, 35, 37], [40, 42, 50, 52]],
      end: 63,
    });
  });
});

describe('a push batches what it plans against the snapshot (§89)', () => {
  const oldRows = [['Name', 'Qty'], ['apple', '3']];
  const newRows = [['Name', 'Qty'], ['apple', '4'], ['pear', '2']];
  const md = `Intro, edited.

| Name | Qty |
| --- | --- |
| apple | 4 |
| pear | 2 |

Outro.
`;
  // 'Intro.' [1,8); table at 8: Name 11, Qty 17, apple 23, 3 at 30, end 33; 'Outro.' [33,40).
  const doc = () => docOf(() => para('Intro.'), () => table(oldRows, widthsFor(newRows)), () => para('Outro.'));

  it('a table patch and a prose splice go out as one write', async () => {
    const client = new FakeDocsClient(doc());
    await updateFromMarkdown(client, 'fake-doc', md);
    expect(client.batches).toHaveLength(1);
    const batch = client.batches[0] as Req[];
    // Reverse document order: the table (later) before the paragraph.
    const firstTable = batch.findIndex((r) => r.insertTableRow);
    const intro = batch.findIndex((r) => r.insertText?.location.index < 8);
    expect(firstTable).toBeGreaterThanOrEqual(0);
    expect(intro).toBeGreaterThan(firstTable);
  });

  it('the patch addresses the cells where the shape and text phases leave them', async () => {
    const client = new FakeDocsClient(doc());
    await updateFromMarkdown(client, 'fake-doc', md);
    const batch = client.batches[0] as Req[];
    const tableReqs = batch.slice(0, batch.findIndex((r) => r.insertText?.location.index < 8));
    // After the row insert the new cells sit at 34 and 36 (cellLayout);
    // '3' → '4' is the splice at 30. Filled in reverse document order.
    expect(tableReqs.filter((r) => r.insertText).map((r) => [r.insertText.location.index, r.insertText.text])).toEqual([
      [36, '2'],
      [34, 'pear'],
      [31, '4'],
    ]);
    // Styles land on the final layout: 'pear' [34,39), '2' [40,42).
    const paraRanges = tableReqs
      .filter((r) => r.updateParagraphStyle?.paragraphStyle.namedStyleType)
      .map((r) => r.updateParagraphStyle.range);
    expect(paraRanges).toContainEqual({ startIndex: 34, endIndex: 39 });
    expect(paraRanges).toContainEqual({ startIndex: 40, endIndex: 42 });
  });

  it('a table whose layout cellLayout does not predict is patched by reads instead', async () => {
    const odd = doc();
    // Anything the prediction can't account for (a nested table, merged
    // cells) shows up as a snapshot that disagrees with it.
    odd.body!.content![1]!.endIndex! += 1;
    const client = new FakeDocsClient(odd);
    await updateFromMarkdown(client, 'fake-doc', md);
    const batches = client.batches as Req[][];
    expect(batches.length).toBeGreaterThan(1);
    expect(batches[0]!.every((r) => r.insertTableRow)).toBe(true);
  });
});

describe('a rebuilt region carries the queued writes (§89)', () => {
  const doc = () => docOf(() => para('first.'), () => para('second.'), () => para('third.'));

  it('a splice below a rebuilt block rides on the rebuild’s first write', async () => {
    const client = new FakeDocsClient(doc());
    // paragraph → heading is a rebuild; 'third.' is spliced.
    await updateFromMarkdown(client, 'fake-doc', '# first.\n\nsecond.\n\nthird, edited.\n');
    expect(client.batches).toHaveLength(1);
    const batch = client.batches[0] as Req[];
    const splice = batch.findIndex((r) => r.insertText?.location.index >= 16);
    const del = batch.findIndex((r) => r.deleteContentRange?.range.startIndex === 1);
    expect(splice).toBeGreaterThanOrEqual(0);
    expect(del).toBeGreaterThan(splice);
  });

  it('a pure deletion and a splice go out as one write', async () => {
    const client = new FakeDocsClient(doc());
    await updateFromMarkdown(client, 'fake-doc', 'first, edited.\n\nthird.\n');
    expect(client.batches).toHaveLength(1);
  });
});
