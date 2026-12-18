/**
 * Docs written by older versions (or earlier pushes) keep their flaws
 * when a push doesn't rebuild the table: blank lines above tables and
 * old column widths. A push now repairs both (DECISIONS §81).
 */
import { describe, expect, it } from 'vitest';
import { FakeDocsClient, type GDocDocument, type GDocStructuralElement } from '../src/gdoc.ts';
import { blankBeforeTableRequests, updateFromMarkdown } from '../src/sync.ts';
import { PAGE_WIDTH_PT, planColumnWidths } from '../src/widths.ts';

let at = 1;
const para = (text: string, extra: Record<string, unknown> = {}): GDocStructuralElement => {
  const el = {
    startIndex: at,
    endIndex: at + text.length + 1,
    paragraph: { elements: [{ textRun: { content: `${text}\n` } }], paragraphStyle: { namedStyleType: 'NORMAL_TEXT' }, ...extra },
  };
  at += text.length + 1;
  return el;
};
const cellOf = (text: string) => {
  const start = at;
  at += text.length + 1;
  return { content: [{ startIndex: start, endIndex: at, paragraph: { elements: [{ textRun: { content: `${text}\n` } }], paragraphStyle: { namedStyleType: 'NORMAL_TEXT' } } }] };
};
const table = (rows: string[][], widths?: number[]): GDocStructuralElement => {
  const start = at;
  at += 1;
  const tableRows = rows.map((r) => {
    at += 1;
    return { tableCells: r.map((t) => { at += 1; return cellOf(t); }) };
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
const deletes = (doc: GDocDocument) =>
  blankBeforeTableRequests(doc).map((r) => (r as any).deleteContentRange.range);

describe('blank lines above tables are removed on push (§81)', () => {
  it('a run of blanks under a paragraph: delete from its newline to before the last blank', () => {
    // 'Only here.' [1,12) blank [12,13) blank [13,14) table
    const doc = docOf(() => para('Only here.'), () => para(''), () => para(''), () => table([['a']]));
    expect(deletes(doc)).toEqual([{ startIndex: 11, endIndex: 13 }]);
  });

  it('a single blank under a heading goes too (the heading merges into it)', () => {
    const doc = docOf(
      () => para('Phases', { paragraphStyle: { namedStyleType: 'HEADING_2' } }),
      () => para(''),
      () => table([['a']]),
    );
    expect(deletes(doc)).toEqual([{ startIndex: 7, endIndex: 8 }]); // "Phases\n" is [1,8)
  });

  it('between two tables one separator stays; extras go', () => {
    const one = docOf(() => para('x'), () => table([['a']]), () => para(''), () => table([['b']]));
    expect(deletes(one)).toEqual([]);
    const two = docOf(() => para('x'), () => table([['a']]), () => para(''), () => para(''), () => table([['b']]));
    const sep = two.body!.content!;
    expect(deletes(two)).toEqual([{ startIndex: sep[2]!.startIndex, endIndex: sep[3]!.startIndex }]);
  });

  it('an empty list item is content, not a blank line', () => {
    const doc = docOf(() => para('x'), () => para('', { bullet: { listId: 'l' } }), () => table([['a']]));
    expect(deletes(doc)).toEqual([]);
  });

  it('several tables: requests come in reverse document order', () => {
    const doc = docOf(() => para('x'), () => para(''), () => table([['a']]), () => para('y'), () => para(''), () => table([['b']]));
    const ranges = deletes(doc);
    expect(ranges).toHaveLength(2);
    expect(ranges[0]!.startIndex).toBeGreaterThan(ranges[1]!.startIndex);
  });
});

describe('unchanged tables get the planned widths (§81)', () => {
  const md = `Intro.

| Key | Value |
| --- | --- |
| alpha | one |
`;
  const rows = [['Key', 'Value'], ['alpha', 'one']];

  it('old widths: one style-only request per differing column, nothing else', async () => {
    const client = new FakeDocsClient(docOf(() => para('Intro.'), () => table(rows, [200, 200])));
    await updateFromMarkdown(client, 'fake-doc', md);
    const flat = client.batches.flat() as Record<string, any>[];
    expect(flat.length).toBeGreaterThan(0);
    expect(flat.every((r) => r.updateTableColumnProperties)).toBe(true);
    expect(flat.map((r) => r.updateTableColumnProperties.columnIndices[0])).toEqual([0, 1]);
  });

  it('planned widths already in place: zero writes (RT-1 holds)', async () => {
    const planned = planColumnWidths(
      rows.map((r) => r.map((text) => [{ text }])),
      PAGE_WIDTH_PT, // the fake doc carries no documentStyle → paged
    );
    const client = new FakeDocsClient(docOf(() => para('Intro.'), () => table(rows, planned)));
    await updateFromMarkdown(client, 'fake-doc', md);
    expect(client.requestCount).toBe(0);
  });
});
