/**
 * No blank line above a table, whatever precedes it (DECISIONS §56,
 * §78). `insertTable` always inserts a newline first and the API
 * refuses to delete it, so the table has to absorb the preceding
 * paragraph's newline at insert time — and the paragraph that newline
 * used to end, now left after the table in that block's style, has to
 * go. Both halves only show on a live doc: the fake client doesn't
 * model insertTable.
 */
import { describe, expect, it } from 'vitest';
import { createFromMarkdown, updateFromMarkdown } from '../../src/sync.ts';
import { PAGELESS_TABLE_WIDTH_PT, planDocumentWidths } from '../../src/widths.ts';
import { mdToCanonical } from '../../src/sync.ts';
import type { GDocDocument, GDocStructuralElement } from '../../src/gdoc.ts';
import type { InlineSpan } from '../../src/blocks.ts';
import { client, sharedDoc, token, trackDoc } from './harness.ts';

const textOf = (el: GDocStructuralElement | undefined): string =>
  el?.paragraph?.elements?.map((e) => e.textRun?.content ?? '').join('') ?? '';

/** What sits directly before each table: its text, or 'TABLE'. */
function tablesPrecededBy(content: GDocStructuralElement[]): string[] {
  return content.flatMap((el, i) =>
    el.table ? [content[i - 1]?.table ? 'TABLE' : textOf(content[i - 1])] : [],
  );
}
const beforeTables = (doc: GDocDocument): string[] => tablesPrecededBy(doc.body?.content ?? []);

/** Empty paragraphs anywhere except the final one (the segment newline). */
function strayBlanks(doc: GDocDocument): { style?: string; at: number }[] {
  const content = doc.body?.content ?? [];
  return content
    .slice(0, -1)
    .filter((el) => el.paragraph && textOf(el) === '\n')
    .map((el) => ({ style: el.paragraph?.paragraphStyle?.namedStyleType, at: el.startIndex ?? -1 }));
}

const table = (v: string) => `| Key | Value |
| --- | --- |
| a | ${v} |
`;

describe.skipIf(!token)('no blank line above tables (§78)', () => {
  it('create: a table after a heading, a list and a quote sits flush; re-push is a noop', async () => {
    const md = `## Phases

${table('1')}
- one
- two

${table('2')}
> quoted

${table('3')}
Closing paragraph.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-1 ${Date.now()}`, md);
    trackDoc(documentId);
    const doc = await client!.getDocument(documentId);
    expect(beforeTables(doc)).toEqual(['Phases\n', 'two\n', 'quoted\n']);
    expect(strayBlanks(doc)).toEqual([]);
    // The preceding blocks kept their own style through the absorb.
    const content = doc.body?.content ?? [];
    const phases = content.find((el) => textOf(el) === 'Phases\n');
    expect(phases?.paragraph?.paragraphStyle?.namedStyleType).toBe('HEADING_1');
    const plan = await updateFromMarkdown(client!, documentId, md);
    expect(plan.requestsSent).toBe(0);
  });

  it('update: a table rebuilt between a paragraph and a heading leaves no heading-styled blank', async () => {
    // The original report: a table under "Known gaps" re-pushed with a
    // cell change came back with an empty HEADING_2 above it — the
    // insertion point was the start of the NEXT heading, whose style
    // the auto-newline took.
    const md = (v: string) => `Starting list, to verify:

${table(v)}
## Family members

Body.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-2 ${Date.now()}`, md('x'));
    trackDoc(documentId);
    await updateFromMarkdown(client!, documentId, md('y'));
    const doc = await client!.getDocument(documentId);
    expect(beforeTables(doc)).toEqual(['Starting list, to verify:\n']);
    expect(strayBlanks(doc)).toEqual([]);
    const content = doc.body?.content ?? [];
    const t = content.findIndex((el) => el.table);
    expect(textOf(content[t + 1])).toBe('Family members\n');
    expect(content[t + 1]?.paragraph?.paragraphStyle?.namedStyleType).toBe('HEADING_1');
    const plan = await updateFromMarkdown(client!, documentId, md('y'));
    expect(plan.requestsSent).toBe(0);
  });

  it('stacked tables keep their mandatory separator', async () => {
    const md = `## Two tables

${table('1')}
${table('2')}
After.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-3 ${Date.now()}`, md);
    trackDoc(documentId);
    const doc = await client!.getDocument(documentId);
    // Docs requires a paragraph between two tables; it stays, shrunk.
    expect(beforeTables(doc)).toEqual(['Two tables\n', '\n']);
    const plan = await updateFromMarkdown(client!, documentId, md);
    expect(plan.requestsSent).toBe(0);
  });

  it('a legacy doc: an unchanged push removes old blanks and re-applies widths (§81)', async () => {
    const md = `Only questions here.

${table('1')}
## Phases

${table('2')}
- item one
- item two

${table('3')}
After.
`;
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync blanks-4 ${Date.now()}`, md);
    trackDoc(documentId);
    // Recreate what older versions left behind: blanks above each table
    // (two above the first, in the next heading's style, like the
    // original report) and the old 468pt-fit widths.
    let doc = await client!.getDocument(documentId);
    const tables = (doc.body?.content ?? []).filter((el) => el.table);
    const reqs: Record<string, unknown>[] = [];
    for (const [i, t] of [...tables.entries()].reverse()) {
      const at = t.startIndex! - 1;
      reqs.push({ insertText: { location: { index: at }, text: i === 0 ? '\n\n' : '\n' } });
    }
    await client!.batchUpdate(documentId, reqs);
    doc = await client!.getDocument(documentId);
    // The blank under the list inherits the bullet; old pushes left a
    // plain one there.
    const listBlank = (doc.body?.content ?? []).find((el) => el.paragraph?.bullet && textOf(el) === '\n')!;
    await client!.batchUpdate(documentId, [{
      deleteParagraphBullets: { range: { startIndex: listBlank.startIndex, endIndex: listBlank.endIndex } },
    }]);
    doc = await client!.getDocument(documentId);
    const t0 = (doc.body?.content ?? []).find((el) => el.table)!;
    await client!.batchUpdate(documentId, [0, 1].map((c) => ({
      updateTableColumnProperties: {
        tableStartLocation: { index: t0.startIndex },
        columnIndices: [c],
        tableColumnProperties: { widthType: 'FIXED_WIDTH', width: { magnitude: 150, unit: 'PT' } },
        fields: 'widthType,width',
      },
    })));
    doc = await client!.getDocument(documentId);
    expect(beforeTables(doc)).toEqual(['\n', '\n', '\n']);

    const plan = await updateFromMarkdown(client!, documentId, md);
    expect(plan.regions).toBe(0); // nothing rebuilt: the repair is cleanup + style only
    doc = await client!.getDocument(documentId);
    expect(beforeTables(doc)).toEqual(['Only questions here.\n', 'Phases\n', 'item two\n']);
    expect(strayBlanks(doc)).toEqual([]);
    const content = doc.body?.content ?? [];
    const style = (text: string) => content.find((el) => textOf(el) === text)?.paragraph;
    expect(style('Phases\n')?.paragraphStyle?.namedStyleType).toBe('HEADING_1');
    expect(style('Only questions here.\n')?.paragraphStyle?.namedStyleType).toBe('NORMAL_TEXT');
    expect(style('item two\n')?.bullet).toBeDefined();
    const planned = planDocumentWidths(
      mdToCanonical(md).filter((b) => b.kind === 'table').map((b) => (b as unknown as { rows: InlineSpan[][][] }).rows),
      PAGELESS_TABLE_WIDTH_PT,
    );
    const widths = content.filter((el) => el.table).map((el) =>
      el.table!.tableStyle!.tableColumnProperties!.map((p) => p.width?.magnitude));
    expect(widths).toEqual(planned);
    expect((await updateFromMarkdown(client!, documentId, md)).requestsSent).toBe(0);
  });
});

/**
 * Editing the block directly above a table (§82). Once 0.7.0 put a
 * heading's or list's newline flush against the table, a push that
 * rebuilt that block tried to delete the newline before the table and
 * the API refused the whole push. Plain paragraphs failed the same way
 * since §56.
 *
 * The cases share one doc, a section each ending in its own "End N."
 * paragraph, edited in one push (DECISIONS §88). Every text and table
 * header carries the section number, so no block matches another
 * section's for the differ or for width pooling (§44).
 */
describe.skipIf(!token)('edits directly above a table (§82)', () => {
  const t = (i: number, v = '1') => `| Key ${i} | Value |
| --- | --- |
| a | ${v} |
`;
  // [label, section i → [before, after, the text expected directly above a table]]
  // The list case is first: of these it is the one whose block above
  // the table still rebuilds (lists aren't spliced, §85), and first
  // keeps that block at the start of the doc, as with a doc per case.
  const cases: [string, (i: number) => [string, string, string]][] = [
    ['list item edited', (i) => [`- one ${i}\n- two ${i}\n\n${t(i)}`, `- one ${i}\n- two ${i} edited\n\n${t(i)}`, `two ${i} edited\n`]],
    ['paragraph edited', (i) => [`Para ${i}.\n\n${t(i)}`, `Para ${i} edited.\n\n${t(i)}`, `Para ${i} edited.\n`]],
    ['heading edited', (i) => [`## Head ${i}\n\n${t(i)}`, `## Head ${i} edited\n\n${t(i)}`, `Head ${i} edited\n`]],
    ['block above deleted', (i) => [`Intro ${i}.\n\nGone ${i}.\n\n${t(i)}`, `Intro ${i}.\n\n${t(i)}`, `Intro ${i}.\n`]],
    ['paragraph inserted above', (i) => [`Intro ${i}.\n\n${t(i)}`, `Intro ${i}.\n\nNew line ${i}.\n\n${t(i)}`, `New line ${i}.\n`]],
    ['paragraph inserted between tables', (i) => [`Intro ${i}.\n\n${t(i)}\n${t(i, '2')}`, `Intro ${i}.\n\n${t(i)}\nBetween ${i}.\n\n${t(i, '2')}`, `Between ${i}.\n`]],
  ];
  const parts = cases.map(([, make], k) => make(k + 1));
  const end = (k: number) => `End ${k + 1}.\n`;
  const doc = (which: 0 | 1) => parts.map((p, k) => `${p[which]}\n${end(k)}`).join('\n');

  const shared = sharedDoc(cases.map(([label]) => label), async () => {
    const { documentId } = await createFromMarkdown(client!, `gdocs-sync above-table ${Date.now()}`, doc(0));
    trackDoc(documentId);
    await updateFromMarkdown(client!, documentId, doc(1));
    const read = await client!.getDocument(documentId);
    const repush = await updateFromMarkdown(client!, documentId, doc(1));
    // Cut the body back into cases: case k runs to its "End k" paragraph.
    const content = read.body?.content ?? [];
    const ends = cases.map((_, k) => content.findIndex((el) => textOf(el) === end(k)));
    const sections = ends.map((e, k) => content.slice(k === 0 ? 0 : ends[k - 1]! + 1, e + 1));
    const blanks = strayBlanks(read);
    const within = (s: GDocStructuralElement[]) => (b: { at: number }) =>
      s.length > 0 && b.at >= (s[0]!.startIndex ?? 0) && b.at < (s[s.length - 1]!.endIndex ?? 0);
    return {
      ends,
      repush,
      sections: sections.map((s) => ({ above: tablesPrecededBy(s), blanks: blanks.filter(within(s)) })),
      blanksAfterLastCase: blanks.filter((b) => !sections.some((s) => within(s)(b))),
    };
  });

  it(`pushes all ${cases.length} edits in one push`, { timeout: 600_000 }, async () => {
    const { ends, blanksAfterLastCase } = await shared.setup();
    expect(ends.every((e, k) => e > (k === 0 ? 0 : ends[k - 1]!))).toBe(true);
    expect(blanksAfterLastCase).toEqual([]);
  });

  it('re-push is a noop', async (ctx) => {
    expect((await shared.result(ctx)).repush.requestsSent).toBe(0);
  });

  it.for(cases.map(([label], k) => [label, k] as const))('%s', async ([, k], ctx) => {
    const section = (await shared.result(ctx)).sections[k]!;
    expect(section.above).toContain(parts[k]![2]);
    expect(section.blanks).toEqual([]);
  });
});
